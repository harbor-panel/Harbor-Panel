package backup

import (
	"context"
	"fmt"
	"os"
	"path/filepath"

	"panel/daemon/internal/server"
)

// MoveDatabaseRequest is MoveDatabaseRequest uit openapi.yaml: kopieer From naar To (beide met de eigen
// gebruiker van die database). To bestaat al en is leeg; het panel maakt hem vooraf aan en ruimt daarna op.
type MoveDatabaseRequest struct {
	From Database `json:"from"`
	To   Database `json:"to"`
}

// MoveDatabase kopieert een database naar een andere host: dump met de MariaDB-tools in een tijdelijke
// container op het netwerk van de server (dat bereikt zowel de MariaDB van de node als een externe host, met
// een tijdelijke egress-uitzondering voor die host) en daarna inladen in het doel. De server staat zolang uit,
// zodat er niets verloren gaat; draaide hij, dan start hij daarna weer (ook na een fout: de bron is dan heel).
func (s *Service) MoveDatabase(ctx context.Context, sv *server.Server, req MoveDatabaseRequest) error {
	if err := ValidateDatabases([]Database{req.From, req.To}); err != nil {
		return fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	if req.From.Host == req.To.Host && req.From.Port == req.To.Port && req.From.Name == req.To.Name {
		return fmt.Errorf("%w: source and destination are the same database", ErrInvalid)
	}
	uuid := sv.UUID()
	wasRunning := sv.WasRunning()
	release, err := sv.HoldStopped()
	if err != nil {
		return fmt.Errorf("stopping server: %w", err)
	}
	defer func() {
		release()
		if wasRunning {
			sv.StartAfter()
		}
	}()
	dir, err := s.tmpDir("dbmove-" + uuid + "-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	uid, gid := s.Mgr.Owner()
	if err := os.Chown(dir, uid, gid); err != nil {
		return err
	}
	if err := s.dump(ctx, sv, req.From, dir); err != nil {
		return fmt.Errorf("dumping %s: %w", req.From.Name, err)
	}
	if req.From.Name != req.To.Name {
		if err := os.Rename(filepath.Join(dir, req.From.Name+".sql"), filepath.Join(dir, req.To.Name+".sql")); err != nil {
			return err
		}
	}
	if err := s.load(ctx, sv, req.To, dir); err != nil {
		return fmt.Errorf("loading into %s: %w", req.To.Name, err)
	}
	s.Log.Info("database moved", "uuid", uuid, "db", req.From.Name, "from", req.From.Host, "to", req.To.Host)
	return nil
}
