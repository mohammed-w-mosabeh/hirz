// Command hirz-agent scans a registered home network and reports to a Hirz server (ADR 0024).
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"runtime"
	"strings"
	"syscall"

	"github.com/mohammed-w-mosabeh/hirz/agent/internal/agent"
)

// stdin is read for the outside-check confirmation (a variable so tests can replace it).
var stdin io.Reader = os.Stdin

const usage = `hirz-agent — Hirz home network agent

  hirz-agent enroll --server <url> --code-file <file> [--allow-http]
  hirz-agent run [--once] [--dry-run]
  hirz-agent outside --server <url> --code-file <file> [--yes] [--allow-http]
      (run once on a computer OUTSIDE your home to test which ports are open from the internet)
  hirz-agent posture enroll --server <url> --code-file <file> [--allow-http]
  hirz-agent posture run [--dry-run]
      (device check-in for this computer: updates, disk encryption, firewall, screen lock, admin use;
       schedule it daily with cron, launchd or Task Scheduler)
  hirz-agent version

The agent only scans the private address ranges an admin registered and consented to in Hirz,
using instructions signed by the server. State: $HIRZ_AGENT_STATE or ~/.config/hirz-agent/agent.json.
`

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	os.Exit(run(ctx, os.Args[1:], os.Getenv, os.Stdout, os.Stderr))
}

func run(ctx context.Context, args []string, getenv func(string) string, out, errw io.Writer) int {
	if len(args) == 0 {
		fmt.Fprint(errw, usage)
		return 1
	}
	path, err := agent.StatePath(getenv)
	if err != nil {
		fmt.Fprintln(errw, err)
		return 1
	}
	switch args[0] {
	case "version":
		fmt.Fprintf(out, "hirz-agent %s %s/%s\n", agent.Version, runtime.GOOS, runtime.GOARCH)
		return 0
	case "enroll":
		fs := flag.NewFlagSet("enroll", flag.ContinueOnError)
		fs.SetOutput(errw)
		server := fs.String("server", "", "Hirz server URL")
		codeFile := fs.String("code-file", "", "file holding the enrolment code")
		allowHTTP := fs.Bool("allow-http", false, "allow plain http (trusted LAN only)")
		if err := fs.Parse(args[1:]); err != nil || *server == "" || *codeFile == "" {
			fmt.Fprint(errw, usage)
			return 1
		}
		srv, err := agent.CheckServer(*server, *allowHTTP)
		if err != nil {
			fmt.Fprintln(errw, err)
			return 1
		}
		code, err := os.ReadFile(*codeFile)
		if err != nil {
			fmt.Fprintln(errw, "can't read the code file")
			return 1
		}
		st, err := agent.Enroll(ctx, srv, strings.TrimSpace(string(code)), runtime.GOOS+"/"+runtime.GOARCH, nil)
		if err != nil {
			fmt.Fprintln(errw, err)
			return 2
		}
		st.AllowHTTP = *allowHTTP
		if err := agent.SaveState(path, st); err != nil {
			fmt.Fprintln(errw, "can't save state:", err)
			return 1
		}
		fmt.Fprintf(out, "Enrolled with %s. Delete the code file, then run `hirz-agent run`.\n", srv)
		return 0
	case "outside":
		fs := flag.NewFlagSet("outside", flag.ContinueOnError)
		fs.SetOutput(errw)
		server := fs.String("server", "", "Hirz server URL")
		codeFile := fs.String("code-file", "", "file holding the outside-check code")
		yes := fs.Bool("yes", false, "don't ask before testing")
		allowHTTP := fs.Bool("allow-http", false, "allow plain http")
		if err := fs.Parse(args[1:]); err != nil || *server == "" || *codeFile == "" {
			fmt.Fprint(errw, usage)
			return 1
		}
		srv, err := agent.CheckServer(*server, *allowHTTP)
		if err != nil {
			fmt.Fprintln(errw, err)
			return 1
		}
		code, err := os.ReadFile(*codeFile)
		if err != nil {
			fmt.Fprintln(errw, "can't read the code file")
			return 1
		}
		confirm := func(t agent.OutsideTask) bool {
			fmt.Fprintf(out, "This will test %d TCP ports on %s from this computer.\n", len(t.Ports), t.Target)
			fmt.Fprintln(out, "Only continue if that is your home's address and this computer is NOT on your home network.")
			if *yes {
				return true
			}
			fmt.Fprint(out, "Continue? [y/N] ")
			var answer string
			_, _ = fmt.Fscanln(stdin, &answer)
			return strings.EqualFold(strings.TrimSpace(answer), "y")
		}
		open, err := agent.Outside(ctx, srv, string(code), nil, nil, confirm)
		if err != nil {
			fmt.Fprintln(errw, err)
			return 2
		}
		if len(open) == 0 {
			fmt.Fprintln(out, "No tested port answered from outside. Results sent to Hirz.")
		} else {
			fmt.Fprintf(out, "Open from outside: %v. Results sent to Hirz; see the Network page.\n", open)
		}
		return 0
	case "posture":
		return posture(ctx, args[1:], getenv, out, errw)
	case "run":
		fs := flag.NewFlagSet("run", flag.ContinueOnError)
		fs.SetOutput(errw)
		once := fs.Bool("once", false, "run one scan and exit")
		dry := fs.Bool("dry-run", false, "print the report instead of sending it (implies --once)")
		if err := fs.Parse(args[1:]); err != nil {
			return 1
		}
		st, err := agent.LoadState(path)
		if err != nil {
			fmt.Fprintln(errw, err)
			return 2
		}
		if _, err := agent.CheckServer(st.Server, st.AllowHTTP); err != nil {
			fmt.Fprintln(errw, err)
			return 1
		}
		r := &agent.Runner{
			Client: &agent.Client{Server: st.Server, Token: st.Token},
			State:  st,
			Log:    errw,
			DryRun: *dry,
			Out:    out,
		}
		if *once || *dry {
			if _, err := r.Once(ctx); err != nil {
				fmt.Fprintln(errw, err)
				return 3
			}
			return 0
		}
		if err := r.Loop(ctx, agent.Sleep); err != nil && ctx.Err() == nil {
			fmt.Fprintln(errw, err)
			return 3
		}
		return 0
	default:
		fmt.Fprint(errw, usage)
		return 1
	}
}

// posture handles `hirz-agent posture enroll|run` (ADR 0030 amendment 30b).
func posture(ctx context.Context, args []string, getenv func(string) string, out, errw io.Writer) int {
	if len(args) == 0 {
		fmt.Fprint(errw, usage)
		return 1
	}
	path, err := agent.PostureStatePath(getenv)
	if err != nil {
		fmt.Fprintln(errw, err)
		return 1
	}
	switch args[0] {
	case "enroll":
		fs := flag.NewFlagSet("posture enroll", flag.ContinueOnError)
		fs.SetOutput(errw)
		server := fs.String("server", "", "Hirz server URL")
		codeFile := fs.String("code-file", "", "file holding the check-in code")
		allowHTTP := fs.Bool("allow-http", false, "allow plain http (trusted LAN only)")
		if err := fs.Parse(args[1:]); err != nil || *server == "" || *codeFile == "" {
			fmt.Fprint(errw, usage)
			return 1
		}
		srv, err := agent.CheckServer(*server, *allowHTTP)
		if err != nil {
			fmt.Fprintln(errw, err)
			return 1
		}
		code, err := os.ReadFile(*codeFile)
		if err != nil {
			fmt.Fprintln(errw, "can't read the code file")
			return 1
		}
		st, err := agent.PostureEnroll(ctx, srv, string(code), runtime.GOOS+"/"+runtime.GOARCH, nil)
		if err != nil {
			fmt.Fprintln(errw, err)
			return 2
		}
		st.AllowHTTP = *allowHTTP
		if err := agent.SavePostureState(path, st); err != nil {
			fmt.Fprintln(errw, "can't save state:", err)
			return 1
		}
		fmt.Fprintln(out, "Set up. Delete the code file, then run `hirz-agent posture run` (and schedule it daily).")
		return 0
	case "run":
		fs := flag.NewFlagSet("posture run", flag.ContinueOnError)
		fs.SetOutput(errw)
		dry := fs.Bool("dry-run", false, "print what would be sent instead of sending it")
		if err := fs.Parse(args[1:]); err != nil {
			return 1
		}
		report := agent.CollectPosture(ctx, collectSys())
		if *dry {
			b, _ := json.MarshalIndent(report, "", "  ")
			fmt.Fprintln(out, string(b))
			return 0
		}
		st, err := agent.LoadPostureState(path)
		if err != nil {
			fmt.Fprintln(errw, err)
			return 2
		}
		if _, err := agent.CheckServer(st.Server, st.AllowHTTP); err != nil {
			fmt.Fprintln(errw, err)
			return 1
		}
		c := &agent.Client{Server: st.Server, Token: st.Token}
		if err := c.SendPosture(ctx, report); err != nil {
			fmt.Fprintln(errw, err)
			return 3
		}
		fmt.Fprintln(out, "Check-in sent. See the Devices page.")
		return 0
	default:
		fmt.Fprint(errw, usage)
		return 1
	}
}

// collectSys is the system the posture collectors read (a variable so tests can fake it).
var collectSys = func() agent.Sys { return agent.RealSys(runtime.GOOS) }
