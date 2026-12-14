package server

import (
	"context"
	"errors"
	"time"

	"panel/daemon/internal/mcproto"
	"panel/daemon/internal/spec"
	"panel/daemon/internal/startgate"
)

// startingMOTD is de melding zonder opmaak (spec zonder server_name).
const startingMOTD = "Server is starting up - join in a moment"

// startGatePoll is hoe vaak de daemon kijkt of de server zelf al antwoordt.
const startGatePoll = 2 * time.Second

// StartGate beantwoordt status-pings en logins zolang de server in de container nog opstart (package startgate).
type StartGate interface {
	// Answers: de server antwoordt zelf op een status-ping.
	Answers(ctx context.Context) bool
	Close() error
}

// responder maakt het antwoord voor een slapende of (starting) opstartende server.
func (s *Server) responder(sl *spec.Sleep, starting bool) *mcproto.Responder {
	motd, kick := sl.Texts()
	rs := &mcproto.Responder{MOTD: motd, Kick: kick}
	if starting {
		rs.MOTD, rs.Version = startingMOTD, "Starting"
	}
	if sl.ServerName != "" {
		rs.Style = mcproto.NewStyle(mcproto.StyleOpts{Name: sl.ServerName, Promo: sl.Promo, Dir: s.m.volume(s.uuid), LogoFallback: sl.FaviconMode != "server_only", Starting: starting})
	}
	return rs
}

// sleepListenerStarting zet de open slaapstand-listener (als die er is) op de startmelding.
func (s *Server) sleepListenerStarting(sp spec.ServerSpec) {
	if sp.Sleep == nil {
		return
	}
	rs := s.responder(sp.Sleep, true)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.sleepL != nil {
		s.sleepL.SetResponder(rs)
	}
}

// openStartGate toont bij servers met slaapstand "is starting up" tot de server zelf antwoordt, online komt of stopt.
// Lukt het niet (geen iptables of setns), dan start de server gewoon zonder melding.
func (s *Server) openStartGate(r *run, sp spec.ServerSpec, pid int) {
	a, ok := sp.Primary()
	if !ok || pid == 0 || sp.Sleep == nil {
		return
	}
	s.mu.Lock()
	if s.ctx.Err() != nil {
		s.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(s.ctx)
	if s.run == r && s.state == StateStarting {
		s.startGate = cancel
	} else {
		cancel() // al online of gestopt: alleen opruimen wat een vorige daemon liet staan
	}
	s.startWG.Add(1)
	s.mu.Unlock()
	go func() {
		defer s.startWG.Done()
		defer cancel()
		s.runStartGate(ctx, sp, pid, a.Port)
	}()
}

func (s *Server) runStartGate(ctx context.Context, sp spec.ServerSpec, pid, port int) {
	if ctx.Err() != nil {
		if err := s.m.cfg.ClearStartGate(pid); err != nil {
			s.m.log.Debug("clearing starting message failed", "uuid", s.uuid, "err", err)
		}
		return
	}
	g, err := s.m.cfg.OpenStartGate(pid, port, s.responder(sp.Sleep, true))
	if errors.Is(err, startgate.ErrUp) {
		return
	}
	if err != nil {
		s.m.log.Warn("starting message not available", "uuid", s.uuid, "err", err)
		return
	}
	defer func() {
		if err := g.Close(); err != nil {
			s.m.log.Debug("closing starting message failed", "uuid", s.uuid, "err", err)
		}
	}()
	t := time.NewTicker(startGatePoll)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		pctx, cancel := context.WithTimeout(ctx, startGatePoll)
		up := g.Answers(pctx)
		cancel()
		if up {
			return
		}
	}
}

// closeStartGateLocked stopt de startmelding (s.mu vastgehouden); het opruimen zelf gebeurt in runStartGate.
func (s *Server) closeStartGateLocked() {
	if s.startGate != nil {
		s.startGate()
		s.startGate = nil
	}
}
