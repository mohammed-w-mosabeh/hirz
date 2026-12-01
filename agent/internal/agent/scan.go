package agent

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"os"
	"sort"
	"strconv"
	"sync"
	"syscall"
	"time"
)

// Device is one host found on the LAN, as reported to the server.
type Device struct {
	IP        string `json:"ip"`
	MAC       string `json:"mac,omitempty"`
	Hostname  string `json:"hostname,omitempty"`
	OpenPorts []int  `json:"openPorts"`
}

// Dialer abstracts TCP connects so scans can be tested without a network.
type Dialer func(ctx context.Context, network, address string) (net.Conn, error)

// Scanner runs discovery and port scans inside the allowed prefixes only.
type Scanner struct {
	Prefixes     []netip.Prefix
	Ports        []int
	ProbePorts   []int
	ProbeTimeout time.Duration
	PortTimeout  time.Duration
	Concurrency  int
	Dial         Dialer
	ReadARP      func() map[netip.Addr]string
	LookupAddr   func(ctx context.Context, addr string) ([]string, error)
	// Optional (2.6b): multicast sockets for mDNS/SSDP, the gateway, resolvers and the IGD client.
	ListenUDP   func() (PacketConn, error)
	Gateway     func() (netip.Addr, bool)
	DNSServers  func() []string
	Wifi        func(ctx context.Context) *Wifi
	HTTP        *http.Client
	DiscoverFor time.Duration
}

// Result is everything one scan found.
type Result struct {
	Devices    []Device
	Router     *Router
	DNSServers []string
	Wifi       *Wifi
}

// DefaultProbePorts are tried to decide whether a host is up (and to fill the ARP cache).
var DefaultProbePorts = []int{80, 443, 22, 445, 53, 8080, 62078}

// NewScanner builds a scanner with real network access.
func NewScanner(prefixes []netip.Prefix, ports []int) *Scanner {
	d := &net.Dialer{}
	return &Scanner{
		Prefixes:     prefixes,
		Ports:        ports,
		ProbePorts:   DefaultProbePorts,
		ProbeTimeout: 300 * time.Millisecond,
		PortTimeout:  500 * time.Millisecond,
		Concurrency:  64,
		Dial:         d.DialContext,
		ReadARP:      readProcARP,
		LookupAddr:   net.DefaultResolver.LookupAddr,
		ListenUDP:    func() (PacketConn, error) { return net.ListenPacket("udp4", ":0") },
		Gateway:      readGateway,
		DNSServers:   readResolvers,
		Wifi:         readNmcliWifi,
		DiscoverFor:  3 * time.Second,
	}
}

func readGateway() (netip.Addr, bool) {
	f, err := os.Open("/proc/net/route")
	if err != nil {
		return netip.Addr{}, false
	}
	defer f.Close()
	return ParseRoute(f)
}

func readResolvers() []string {
	f, err := os.Open("/etc/resolv.conf")
	if err != nil {
		return nil
	}
	defer f.Close()
	return ParseResolvConf(f)
}

func readProcARP() map[netip.Addr]string {
	f, err := os.Open("/proc/net/arp")
	if err != nil {
		return map[netip.Addr]string{}
	}
	defer f.Close()
	return ParseARP(f)
}

// ErrOutside means a connect to an address outside the allowed prefixes was attempted (a bug guard).
var ErrOutside = errors.New("address outside the registered networks")

// connect returns open=true on success and alive=true on success or an active refusal.
func (s *Scanner) connect(ctx context.Context, ip netip.Addr, port int, timeout time.Duration) (open, alive bool, err error) {
	if !Allowed(s.Prefixes, ip) {
		return false, false, ErrOutside
	}
	c, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	conn, e := s.Dial(c, "tcp", net.JoinHostPort(ip.String(), strconv.Itoa(port)))
	if e == nil {
		_ = conn.Close()
		return true, true, nil
	}
	return false, errors.Is(e, syscall.ECONNREFUSED), nil
}

func (s *Scanner) pool(ctx context.Context, n int, work func(i int)) {
	conc := s.Concurrency
	if conc <= 0 {
		conc = 1
	}
	sem := make(chan struct{}, conc)
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		if ctx.Err() != nil {
			break
		}
		sem <- struct{}{}
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			defer func() { <-sem }()
			work(i)
		}(i)
	}
	wg.Wait()
}

// multicast runs mDNS and SSDP discovery concurrently (2.6b); replies from outside the prefixes are ignored.
func (s *Scanner) multicast(ctx context.Context) (map[netip.Addr]string, []SSDPReply) {
	if s.ListenUDP == nil {
		return nil, nil
	}
	wait := s.DiscoverFor
	if wait <= 0 {
		wait = 3 * time.Second
	}
	var names map[netip.Addr]string
	var replies []SSDPReply
	var wg sync.WaitGroup
	if c, err := s.ListenUDP(); err == nil {
		wg.Add(1)
		go func() { defer wg.Done(); names = DiscoverMDNS(ctx, c, s.Prefixes, wait) }()
	}
	if c, err := s.ListenUDP(); err == nil {
		wg.Add(1)
		go func() { defer wg.Done(); replies = DiscoverSSDP(ctx, c, s.Prefixes, wait) }()
	}
	wg.Wait()
	return names, replies
}

// router inspects the gateway's UPnP IGD, if the gateway is inside the prefixes.
func (s *Scanner) router(ctx context.Context, replies []SSDPReply) *Router {
	if s.Gateway == nil {
		return nil
	}
	gw, ok := s.Gateway()
	if !ok || !Allowed(s.Prefixes, gw) {
		return nil
	}
	r := &Router{IP: gw.String(), Mappings: []PortMapping{}}
	igd := IGD{HTTP: s.HTTP, Allowed: func(a netip.Addr) bool { return Allowed(s.Prefixes, a) }}
	for _, rep := range replies {
		if rep.Addr != gw || !rep.IsIGD() || rep.Location == "" {
			continue
		}
		if info, err := igd.Inspect(ctx, rep.Location); err == nil {
			info.IP = gw.String()
			return &info
		}
	}
	return r
}

// Scan discovers live hosts and their open ports. It never touches an address outside s.Prefixes.
func (s *Scanner) Scan(ctx context.Context) (Result, error) {
	names, replies := s.multicast(ctx)
	servers := map[netip.Addr]bool{}
	for _, r := range replies {
		servers[r.Addr] = true
	}
	hosts := Hosts(s.Prefixes)
	alive := make([]bool, len(hosts))
	var guard error
	var mu sync.Mutex
	s.pool(ctx, len(hosts), func(i int) {
		for _, p := range s.ProbePorts {
			_, up, err := s.connect(ctx, hosts[i], p, s.ProbeTimeout)
			if err != nil {
				mu.Lock()
				guard = err
				mu.Unlock()
				return
			}
			if up {
				alive[i] = true
				return
			}
		}
	})
	if guard != nil {
		return Result{}, guard
	}
	macs := map[netip.Addr]string{}
	if s.ReadARP != nil {
		macs = s.ReadARP()
	}
	var live []netip.Addr
	for i, h := range hosts {
		_, mdns := names[h]
		if alive[i] || macs[h] != "" || mdns || servers[h] {
			live = append(live, h)
		}
	}
	devices := make([]Device, len(live))
	type job struct{ host, port int }
	var jobs []job
	for i := range live {
		for _, p := range s.Ports {
			jobs = append(jobs, job{i, p})
		}
	}
	open := make([][]int, len(live))
	s.pool(ctx, len(jobs), func(k int) {
		j := jobs[k]
		if ok, _, _ := s.connect(ctx, live[j.host], j.port, s.PortTimeout); ok {
			mu.Lock()
			open[j.host] = append(open[j.host], j.port)
			mu.Unlock()
		}
	})
	for i, h := range live {
		ports := open[i]
		if ports == nil {
			ports = []int{}
		}
		sort.Ints(ports)
		host := s.hostname(ctx, h)
		if host == "" {
			host = names[h]
		}
		devices[i] = Device{IP: h.String(), MAC: macs[h], OpenPorts: ports, Hostname: host}
	}
	res := Result{Devices: devices, Router: s.router(ctx, replies)}
	if s.DNSServers != nil {
		res.DNSServers = s.DNSServers()
	}
	if s.Wifi != nil {
		res.Wifi = s.Wifi(ctx)
	}
	return res, ctx.Err()
}

func (s *Scanner) hostname(ctx context.Context, ip netip.Addr) string {
	if s.LookupAddr == nil {
		return ""
	}
	c, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	names, err := s.LookupAddr(c, ip.String())
	if err != nil || len(names) == 0 {
		return ""
	}
	n := names[0]
	if len(n) > 0 && n[len(n)-1] == '.' {
		n = n[:len(n)-1]
	}
	if len(n) > 200 {
		n = n[:200]
	}
	return n
}
