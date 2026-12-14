package startgate

import (
	"bufio"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"panel/daemon/internal/mcproto"
)

func TestRefusesHostNamespace(t *testing.T) {
	if _, err := Open(os.Getpid(), 25565, &mcproto.Responder{}); err == nil || !strings.Contains(err.Error(), "host network") {
		t.Fatal(err)
	}
	if err := Clear(0); err == nil {
		t.Fatal("pid 0 geaccepteerd")
	}
}

// netns start een proces in een eigen, lege netwerk-namespace met loopback aan.
func netns(t *testing.T) int {
	t.Helper()
	if os.Getuid() != 0 {
		t.Skip("root nodig")
	}
	cmd := exec.Command("unshare", "-n", "sh", "-c", "ip link set lo up && echo ok && exec sleep 60")
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Skip("geen unshare:", err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	if l, _ := bufio.NewReader(out).ReadString('\n'); l != "ok\n" {
		t.Skip("geen netwerk-namespace")
	}
	return cmd.Process.Pid
}

// TestThreadsRestored: geen enkele thread van het proces (ook niet de hoofdthread) blijft in de andere namespace.
func TestThreadsRestored(t *testing.T) {
	ns, err := openNS(netns(t))
	if err != nil {
		t.Fatal(err)
	}
	defer ns.Close()
	want, _ := os.Readlink("/proc/self/ns/net")
	var wg sync.WaitGroup
	for range 50 {
		wg.Go(func() { _ = inNS(ns, func() error { time.Sleep(5 * time.Millisecond); return nil }) })
	}
	wg.Wait()
	tasks, _ := filepath.Glob("/proc/self/task/*/ns/net")
	for _, f := range tasks {
		if got, err := os.Readlink(f); err == nil && got != want {
			t.Errorf("%s: %s, verwacht %s", f, got, want)
		}
	}
}

func TestOpenAnswersClose(t *testing.T) {
	pid := netns(t)
	ns, err := openNS(pid)
	if err != nil {
		t.Fatal(err)
	}
	defer ns.Close()
	natRules := func() string {
		var out []byte
		if err := inNS(ns, func() (err error) { out, err = exec.Command("iptables", "-t", "nat", "-S").CombinedOutput(); return }); err != nil {
			t.Skip("geen iptables:", err)
		}
		return string(out)
	}
	natRules()
	const port = 25565
	g, err := Open(pid, port, &mcproto.Responder{MOTD: "start"})
	if err != nil {
		t.Fatal(err)
	}
	if s := natRules(); strings.Count(s, "-A PREROUTING -j "+Chain) != 1 || !strings.Contains(s, "--dport 25565") || !strings.Contains(s, "--datestop") {
		t.Fatalf("regels:\n%s", s)
	}
	if g.Answers(context.Background()) {
		t.Fatal("Answers zonder server")
	}
	// Alsof de vorige daemon wegviel: opnieuw openen vervangt de oude regels.
	g2, err := Open(pid, port, &mcproto.Responder{MOTD: "start"})
	if err != nil {
		t.Fatal(err)
	}
	if s := natRules(); strings.Count(s, "-A PREROUTING -j "+Chain) != 1 || strings.Count(s, "--dport 25565") != 1 {
		t.Fatalf("regels na heropenen:\n%s", s)
	}
	g.l.Close()
	// De server kan zijn poort gewoon binden en wordt dan herkend.
	var srv *mcproto.Listener
	if err := inNS(ns, func() (err error) {
		srv, err = mcproto.Listen("0.0.0.0:25565", &mcproto.Responder{MOTD: "echt"})
		return
	}); err != nil {
		t.Fatal("poort bezet:", err)
	}
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if !g2.Answers(ctx) {
		t.Fatal("server niet herkend")
	}
	if err := g2.Close(); err != nil {
		t.Fatal(err)
	}
	if s := natRules(); strings.Contains(s, Chain) {
		t.Fatalf("niet opgeruimd:\n%s", s)
	}
	if _, err := Open(pid, port, &mcproto.Responder{}); !errors.Is(err, ErrUp) {
		t.Fatal("ErrUp verwacht:", err)
	}
}
