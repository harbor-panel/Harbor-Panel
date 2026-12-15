package backup

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"panel/daemon/internal/engine"
	"panel/daemon/internal/panel"
	"panel/daemon/internal/server"
	"panel/daemon/internal/spec"
)

type nopRep struct{}

func (nopRep) ReportStatus(string, string)        {}
func (nopRep) ReportInstall(string, bool, string) {}
func (nopRep) ReportEvent(string, panel.Event)    {}

const moveUUID = "33333333-3333-4333-8333-333333333333"

// dbtool-containers in de fake: dump schrijft <naam>.sql in /work, load leest hem; de rest zoals altijd.
type toolLog struct {
	mu     sync.Mutex
	dumps  []string // DB_HOST/DB_NAME van elke dump
	loads  []string // DB_HOST/DB_NAME=inhoud van elke load
	failOn string   // "dump" of "load": die stap faalt
}

func (l *toolLog) behavior(c *engine.FakeContainer) {
	if !strings.Contains(c.Config.Name, "-dbtool-") {
		engine.DefaultBehavior(c)
		return
	}
	env := map[string]string{}
	for _, kv := range c.Config.Env {
		k, v, _ := strings.Cut(kv, "=")
		env[k] = v
	}
	script := strings.Join(c.Config.Entrypoint, " ")
	dir := c.Config.Mounts[0].Source
	file := filepath.Join(dir, env["DB_NAME"]+".sql")
	l.mu.Lock()
	defer l.mu.Unlock()
	switch {
	case strings.Contains(script, "mariadb-dump"):
		if l.failOn == "dump" {
			c.Exit(1)
			return
		}
		l.dumps = append(l.dumps, env["DB_HOST"]+"/"+env["DB_NAME"])
		_ = os.WriteFile(file, []byte("CREATE TABLE t (id int);"), 0o600)
	default:
		if l.failOn == "load" {
			c.Exit(1)
			return
		}
		b, _ := os.ReadFile(file)
		l.loads = append(l.loads, env["DB_HOST"]+"/"+env["DB_NAME"]+"="+string(b))
	}
	c.Exit(0)
}

func newMoveEnv(t *testing.T) (*Service, *server.Server, *toolLog) {
	t.Helper()
	eng := engine.NewFake()
	tl := &toolLog{}
	eng.Behavior = tl.behavior
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	m := server.NewManager(server.Config{DataDir: t.TempDir(), Instance: "unit", UID: os.Getuid(), GID: os.Getgid(), StopTimeout: 2 * time.Second, DiskInterval: time.Hour, StatsInterval: time.Hour}, eng, nopRep{}, log)
	t.Cleanup(m.Close)
	sv, _, err := m.Create(spec.ServerSpec{
		UUID: moveUUID, Type: "game", Image: "alpine:3.20", Startup: "run", Stop: spec.Stop{Type: "command", Value: "stop"},
		Environment: map[string]string{}, Limits: spec.Limits{MemoryMB: 256, DiskMB: 100},
		Install: spec.Install{Image: "alpine:3.20", Script: "true"}, SkipInstall: true,
		Allocations: []spec.Allocation{{IP: "127.0.0.1", Port: 25565, Primary: true}},
	})
	if err != nil {
		t.Fatal(err)
	}
	return &Service{Mgr: m, Log: log}, sv, tl
}

func TestMoveDatabase(t *testing.T) {
	s, sv, tl := newMoveEnv(t)
	from := Database{Name: "s1_shop", Host: "panel-mariadb", Port: 3306, Username: "u1_shop", Password: "geheim-1"}
	to := Database{Name: "s1_shop", Host: "db.example.test", Port: 3307, Username: "u1_shop", Password: "geheim-1"}
	if err := s.MoveDatabase(context.Background(), sv, MoveDatabaseRequest{From: from, To: to}); err != nil {
		t.Fatal(err)
	}
	if len(tl.dumps) != 1 || tl.dumps[0] != "panel-mariadb/s1_shop" {
		t.Fatalf("dumps: %v", tl.dumps)
	}
	if len(tl.loads) != 1 || tl.loads[0] != "db.example.test/s1_shop=CREATE TABLE t (id int);" {
		t.Fatalf("loads: %v", tl.loads)
	}
	// andere naam in het doel: het bestand gaat mee
	tl.dumps, tl.loads = nil, nil
	to.Name = "s1_shop2"
	if err := s.MoveDatabase(context.Background(), sv, MoveDatabaseRequest{From: from, To: to}); err != nil {
		t.Fatal(err)
	}
	if len(tl.loads) != 1 || tl.loads[0] != "db.example.test/s1_shop2=CREATE TABLE t (id int);" {
		t.Fatalf("loads: %v", tl.loads)
	}
	// geen tijdelijke mappen achtergelaten
	if left, _ := filepath.Glob(filepath.Join(s.Mgr.DataDir(), "tmp", "dbmove-*")); len(left) != 0 {
		t.Fatalf("temp dirs left: %v", left)
	}
}

func TestMoveDatabaseErrors(t *testing.T) {
	s, sv, tl := newMoveEnv(t)
	db := Database{Name: "s1_a", Host: "panel-mariadb", Port: 3306, Username: "u1_a", Password: "pw"}
	if err := s.MoveDatabase(context.Background(), sv, MoveDatabaseRequest{From: db, To: db}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("same database: %v", err)
	}
	bad := db
	bad.Name = "x; drop"
	if err := s.MoveDatabase(context.Background(), sv, MoveDatabaseRequest{From: bad, To: db}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("invalid name: %v", err)
	}
	to := db
	to.Host = "db.example.test"
	tl.failOn = "load"
	err := s.MoveDatabase(context.Background(), sv, MoveDatabaseRequest{From: db, To: to})
	if err == nil || !strings.Contains(err.Error(), "loading into s1_a") || strings.Contains(err.Error(), "pw") {
		t.Fatalf("load failure: %v", err)
	}
	tl.failOn = "dump"
	if err := s.MoveDatabase(context.Background(), sv, MoveDatabaseRequest{From: db, To: to}); err == nil || !strings.Contains(err.Error(), "dumping s1_a") {
		t.Fatalf("dump failure: %v", err)
	}
}
