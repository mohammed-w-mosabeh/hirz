package agent

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"time"
)

// Runner performs one cycle: fetch and verify the config, scan, report.
type Runner struct {
	Client     *Client
	State      State
	NewScanner func(cfg Config) (*Scanner, error)
	Log        io.Writer
	DryRun     bool
	Out        io.Writer
}

func (r *Runner) logf(msg string) {
	if r.Log != nil {
		_, _ = io.WriteString(r.Log, time.Now().UTC().Format(time.RFC3339)+" "+msg+"\n")
	}
}

// Once runs a single cycle and returns the interval the server asked for.
func (r *Runner) Once(ctx context.Context) (time.Duration, error) {
	cfg, err := r.Client.FetchConfig(ctx, r.State)
	if err != nil {
		return 0, err
	}
	interval := time.Duration(cfg.ScanIntervalMinutes) * time.Minute
	if interval < 15*time.Minute {
		interval = 15 * time.Minute
	}
	if len(cfg.CIDRs) == 0 {
		r.logf("no consented network to scan yet; waiting")
		return interval, nil
	}
	newScanner := r.NewScanner
	if newScanner == nil {
		newScanner = func(cfg Config) (*Scanner, error) {
			p, err := CheckCIDRs(cfg.CIDRs)
			if err != nil {
				return nil, err
			}
			return NewScanner(p, cfg.Ports), nil
		}
	}
	sc, err := newScanner(cfg)
	if err != nil {
		return 0, err
	}
	started := time.Now()
	res, err := sc.Scan(ctx)
	if err != nil {
		return 0, err
	}
	rep := Report{
		NetworkID:  cfg.NetworkID,
		StartedAt:  started.UnixMilli(),
		FinishedAt: time.Now().UnixMilli(),
		Version:    Version,
		Devices:    res.Devices,
		Router:     res.Router,
		DNSServers: res.DNSServers,
		Wifi:       res.Wifi,
	}
	if r.DryRun {
		if r.Out != nil {
			enc := json.NewEncoder(r.Out)
			enc.SetIndent("", "  ")
			return interval, enc.Encode(rep)
		}
		return interval, nil
	}
	if err := r.Client.SendReport(ctx, rep); err != nil {
		return 0, err
	}
	r.logf("scan reported")
	return interval, nil
}

// Loop runs cycles until ctx ends. Transient errors retry after 5 minutes; a revoked token stops.
func (r *Runner) Loop(ctx context.Context, sleep func(context.Context, time.Duration) bool) error {
	for {
		next, err := r.Once(ctx)
		if errors.Is(err, ErrAuth) {
			return err
		}
		if err != nil {
			r.logf("cycle failed: " + err.Error())
			next = 5 * time.Minute
		}
		if !sleep(ctx, next) {
			return ctx.Err()
		}
	}
}

// Sleep waits d or until ctx is done; false means stop.
func Sleep(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}
