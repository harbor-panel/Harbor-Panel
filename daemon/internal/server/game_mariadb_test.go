package server

import (
	"context"
	"io"
	"log/slog"
	"testing"
	"time"

	"panel/daemon/internal/engine"
	"panel/daemon/internal/spec"
)

// Game-servers bereiken de MariaDB van de node via hun eigen netwerk (bv. LuckPerms gedeeld in een Minecraft-netwerk).
func TestGameServerNetworkHasMariaDB(t *testing.T) {
	eng := engine.NewFake()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	m := NewManager(Config{DataDir: t.TempDir(), Instance: "unit", MariaDB: "panel-mariadb", StopTimeout: 2 * time.Second, DiskInterval: time.Hour, StatsInterval: time.Hour}, eng, nopRep{}, log)
	t.Cleanup(m.Close)
	if _, err := eng.Create(context.Background(), engine.ContainerConfig{Name: "panel-mariadb", Image: "mariadb:11"}); err != nil {
		t.Fatal(err)
	}
	_, _, err := m.Create(spec.ServerSpec{
		UUID: uuidA, Type: "game", Image: "alpine:3.20", Startup: "run", Stop: spec.Stop{Type: "command", Value: "stop"},
		Environment: map[string]string{}, Limits: spec.Limits{MemoryMB: 256, DiskMB: 100},
		Install: spec.Install{Image: "alpine:3.20", Script: "true"}, SkipInstall: true,
		Allocations: []spec.Allocation{{IP: "127.0.0.1", Port: 25565, Primary: true}},
	})
	if err != nil {
		t.Fatal(err)
	}
	net := eng.Network(SiteNetwork(uuidA))
	if net == nil || !net.Connected["panel-mariadb"] {
		t.Fatalf("panel-mariadb not on %s: %+v", SiteNetwork(uuidA), net)
	}
}
