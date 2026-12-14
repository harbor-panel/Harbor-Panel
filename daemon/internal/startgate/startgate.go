// Package startgate laat de daemon namens een opstartende Minecraft-server antwoorden ("is starting up").
//
// Zodra de container draait, is de poort op de host van Docker. Daarom luistert de daemon in de
// netwerk-namespace van de container zelf, op een willekeurige poort, en stuurt een eigen nat-keten
// (Chain) in diezelfde namespace nieuwe verbindingen voor de serverpoort daarheen. Op de host verandert
// niets: geen regels, geen extra poort. Minecraft kan zijn poort gewoon binden, want het luisteradres is
// een andere poort en alleen verkeer van buiten de container gaat door PREROUTING.
//
// De regel verloopt vanzelf na MaxAge (xt_time), zodat een server die nooit "klaar" meldt, of een daemon
// die wegvalt, niet onbereikbaar blijft. Nodig: root, iptables en setns (RestrictNamespaces=net in de unit).
package startgate

import (
	"context"
	"errors"
	"fmt"
	"os"
	"runtime"
	"strings"
	"time"

	"golang.org/x/sys/unix"

	"panel/daemon/internal/egress"
	"panel/daemon/internal/mcproto"
)

// Chain is de eigen nat-keten in de netwerk-namespace van de container.
const Chain = "PANEL-STARTING"

// MaxAge is hoe lang de omleiding hoogstens geldt.
const MaxAge = 30 * time.Minute

// cmdTimeout begrenst elk iptables-commando.
const cmdTimeout = 10 * time.Second

// ErrUp: de server antwoordt al zelf, een startmelding is niet nodig.
var ErrUp = errors.New("startgate: server already answers")

// Gate is een open startmelding; Close haalt hem weg.
type Gate struct {
	ns   *os.File
	port int
	l    *mcproto.Listener
}

// openNS opent de netwerk-namespace van pid. De namespace van de host (hergebruikte pid, network=host) wordt geweigerd.
func openNS(pid int) (*os.File, error) {
	if pid <= 0 {
		return nil, errors.New("startgate: container has no process")
	}
	f, err := os.Open(fmt.Sprintf("/proc/%d/ns/net", pid))
	if err != nil {
		return nil, err
	}
	var own, other unix.Stat_t
	if err = errors.Join(unix.Stat("/proc/self/ns/net", &own), unix.Fstat(int(f.Fd()), &other)); err == nil && own.Dev == other.Dev && own.Ino == other.Ino {
		err = errors.New("startgate: refusing the host network namespace")
	}
	if err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

// inNS voert fn uit in de namespace ns en zet de thread daarna terug. Lukt dat niet, dan blijft de thread vast aan
// de goroutine en gooit Go hem weg: er komt nooit een thread met de verkeerde namespace terug in de pool. Alleen op
// weggooien vertrouwen kan niet, want de hoofdthread (/proc/self) blijft altijd bestaan.
func inNS(ns *os.File, fn func() error) error {
	done := make(chan error, 1)
	go func() {
		runtime.LockOSThread()
		own, err := os.Open("/proc/thread-self/ns/net")
		if err != nil {
			runtime.UnlockOSThread()
			done <- err
			return
		}
		defer own.Close()
		if err := unix.Setns(int(ns.Fd()), unix.CLONE_NEWNET); err != nil {
			runtime.UnlockOSThread()
			done <- fmt.Errorf("startgate: setns: %w", err)
			return
		}
		err = fn()
		if unix.Setns(int(own.Fd()), unix.CLONE_NEWNET) == nil {
			runtime.UnlockOSThread()
		}
		done <- err
	}()
	return <-done
}

func iptables(stdin, name string, args ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), cmdTimeout)
	defer cancel()
	_, err := egress.ExecRunner(ctx, stdin, name, args...)
	return err
}

// clear haalt de sprong en de keten weg (in de namespace); ontbreken ze, dan gebeurt er niets.
func clear() error {
	if iptables("", "iptables", "-w", "5", "-t", "nat", "-n", "-L", Chain) != nil {
		return nil
	}
	for iptables("", "iptables", "-w", "5", "-t", "nat", "-D", "PREROUTING", "-j", Chain) == nil {
	}
	return errors.Join(
		iptables("", "iptables", "-w", "5", "-t", "nat", "-F", Chain),
		iptables("", "iptables", "-w", "5", "-t", "nat", "-X", Chain),
	)
}

// Clear ruimt een omleiding op die een vorige daemon liet staan.
func Clear(pid int) error {
	ns, err := openNS(pid)
	if err != nil {
		return err
	}
	defer ns.Close()
	return inNS(ns, clear)
}

func rules(port, to int, until time.Time) string {
	return strings.Join([]string{
		"*nat",
		":" + Chain + " - [0:0]",
		fmt.Sprintf("-A %s -p tcp -m tcp --dport %d -m time --datestop %s -j REDIRECT --to-ports %d", Chain, port, until.UTC().Format("2006-01-02T15:04:05"), to),
		"-I PREROUTING 1 -j " + Chain,
		"COMMIT", "",
	}, "\n")
}

// Open beantwoordt nieuwe verbindingen voor port in de container van pid met rs. ErrUp als de server al antwoordt.
func Open(pid, port int, rs *mcproto.Responder) (*Gate, error) {
	ns, err := openNS(pid)
	if err != nil {
		return nil, err
	}
	g := &Gate{ns: ns, port: port}
	err = inNS(ns, func() error {
		if err := clear(); err != nil {
			return err
		}
		if g.ping(context.Background()) == nil {
			return ErrUp
		}
		l, err := mcproto.Listen("0.0.0.0:0", rs)
		if err != nil {
			return err
		}
		if err := iptables(rules(port, l.Port(), time.Now().Add(MaxAge)), "iptables-restore", "-w", "5", "--noflush"); err != nil {
			l.Close()
			return err
		}
		g.l = l
		return nil
	})
	if err != nil {
		ns.Close()
		return nil, err
	}
	return g, nil
}

// Answers meldt of de server zelf al op een status-ping antwoordt. De ping komt van binnen de container en
// gaat dus niet door de omleiding.
func (g *Gate) Answers(ctx context.Context) bool {
	return inNS(g.ns, func() error { return g.ping(ctx) }) == nil
}

// ping vraagt de status aan de server zelf (aanroepen in de namespace).
func (g *Gate) ping(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	_, err := mcproto.PingStatus(ctx, fmt.Sprintf("127.0.0.1:%d", g.port))
	return err
}

// Close haalt de omleiding weg en stopt met luisteren. Eenmalig aanroepen.
func (g *Gate) Close() error {
	err := inNS(g.ns, clear)
	g.l.Close()
	return errors.Join(err, g.ns.Close())
}
