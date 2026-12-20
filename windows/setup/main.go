//go:build windows

package main

import (
	"archive/zip"
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
	"golang.org/x/term"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unsafe"
)

//go:embed payload.zip
var payload []byte

const name = "RelayVaultPC"

var failed = errors.New("setup failed")

func extract(dir string, remoteOnly bool) error {
	z, e := zip.NewReader(bytes.NewReader(payload), int64(len(payload)))
	if e != nil {
		return e
	}
	for _, f := range z.File {
		if !filepath.IsLocal(f.Name) || !f.Mode().IsRegular() {
			return failed
		}
		if remoteOnly && !remoteFile(f.Name) {
			continue
		}
		path := filepath.Join(dir, f.Name)
		if e = os.MkdirAll(filepath.Dir(path), 0755); e != nil {
			return e
		}
		r, e := f.Open()
		if e != nil {
			return e
		}
		w, e := os.OpenFile(path, os.O_EXCL|os.O_CREATE|os.O_WRONLY, 0644)
		if e != nil {
			r.Close()
			return e
		}
		_, e = io.Copy(w, r)
		r.Close()
		closeErr := w.Close()
		if e != nil || closeErr != nil {
			return failed
		}
	}
	return nil
}
func lock(path, access string) error {
	// OWNER RIGHTS limits implicit WRITE_DAC for filtered creator tokens.
	sd, e := windows.SecurityDescriptorFromString("D:P(A;OICI;RC;;;OW)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)" + access)
	if e != nil {
		return e
	}
	acl, _, e := sd.DACL()
	if e != nil || acl == nil {
		return failed
	}
	return windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, acl, nil)
}
func wait(s *mgr.Service, state svc.State) error {
	for i := 0; i < 120; i++ {
		q, e := s.Query()
		if e != nil {
			return e
		}
		if q.State == state {
			return nil
		}
		time.Sleep(250 * time.Millisecond)
	}
	return failed
}
func install(dir, agent string) error {
	if !regexp.MustCompile(`^S-1-5-21-([1-9][0-9]{0,9}-){3}[1-9][0-9]{0,9}$`).MatchString(agent) {
		return failed
	}
	user, e := windows.StringToSid(agent)
	if e != nil {
		return e
	}
	username, domain, kind, e := user.LookupAccount("")
	if e != nil || kind != windows.SidTypeUser {
		return failed
	}
	fmt.Println("RelayVault PC - test accounts only. Connect Windows user", domain, username)
	fmt.Print("Set management password (16+ characters): ")
	pass, e := term.ReadPassword(int(os.Stdin.Fd()))
	if e != nil {
		return e
	}
	defer clear(pass)
	fmt.Print("\nRepeat password: ")
	repeat, e := term.ReadPassword(int(os.Stdin.Fd()))
	defer clear(repeat)
	if e != nil || !bytes.Equal(pass, repeat) || len(pass) < 16 {
		return failed
	}
	fmt.Println("\nInstalling local service...")
	m, e := mgr.Connect()
	if e != nil {
		return e
	}
	defer m.Disconnect()
	if e = os.Mkdir(dir, 0755); e != nil {
		return e
	}
	ok := false
	defer func() {
		if !ok {
			os.RemoveAll(dir)
		}
	}()
	if e = lock(dir, "(A;OICI;0x1200a9;;;AU)"); e != nil {
		return e
	}
	if e = extract(dir, false); e != nil {
		return e
	}
	account := `NT SERVICE\` + name
	s, e := m.CreateService(name, filepath.Join(dir, "RelayVaultHost.exe"), mgr.Config{StartType: mgr.StartAutomatic, ServiceStartName: account, SidType: windows.SERVICE_SID_TYPE_UNRESTRICTED})
	if e != nil {
		return e
	}
	defer s.Close()
	defer func() {
		if !ok {
			s.Control(svc.Stop)
			wait(s, svc.Stopped)
			s.Delete()
		}
	}()
	id, _, _, e := windows.LookupSID("", account)
	if e != nil {
		return e
	}
	config, _ := json.Marshal(map[string]string{"owner": id.String(), "agent": agent})
	if e = os.WriteFile(filepath.Join(dir, "identity.json"), config, 0644); e != nil {
		return e
	}
	store := filepath.Join(dir, "store")
	if e = os.Mkdir(store, 0700); e != nil {
		return e
	}
	if e = lock(store, "(A;OICI;0x1301bf;;;"+id.String()+")"); e != nil {
		return e
	}
	if e = os.Mkdir(filepath.Join(store, "tmp"), 0700); e != nil {
		return e
	}
	cmd := exec.Command(filepath.Join(dir, "node.exe"), "scripts/pc-service.mjs", "init")
	cmd.Dir = dir
	cmd.Stdin = bytes.NewReader(pass)
	root, e := windows.GetWindowsDirectory()
	if e != nil {
		return e
	}
	cmd.Env = []string{"SystemRoot=" + root, "TEMP=" + filepath.Join(store, "tmp"), "TMP=" + filepath.Join(store, "tmp")}
	if e = cmd.Run(); e != nil {
		return e
	}
	if e = s.Start(); e != nil {
		return e
	}
	if e = wait(s, svc.Running); e != nil {
		return e
	}
	ok = true
	return nil
}
func uninstall(dir string) error {
	m, e := mgr.Connect()
	if e != nil {
		return e
	}
	defer m.Disconnect()
	s, e := m.OpenService(name)
	if e != nil {
		return e
	}
	defer s.Close()
	c, e := s.Config()
	if e != nil || !strings.EqualFold(strings.Trim(c.BinaryPathName, "\""), filepath.Join(dir, "RelayVaultHost.exe")) {
		return failed
	}
	fmt.Println("Permanently delete this PC vault and keys? Type DELETE")
	var answer string
	fmt.Scanln(&answer)
	if answer != "DELETE" {
		return failed
	}
	s.Control(svc.Stop)
	if wait(s, svc.Stopped) != nil {
		return failed
	}
	if e = s.Delete(); e != nil {
		return e
	}
	return os.RemoveAll(dir)
}

type shellInfo struct {
	Size, Mask                        uint32
	Window                            uintptr
	Verb, File, Parameters, Directory *uint16
	Show                              int32
	Instance, IDList, Class, ClassKey uintptr
	HotKey                            uint32
	Icon                              uintptr
	Process                           windows.Handle
}

func ptr(s string) *uint16 { p, _ := windows.UTF16PtrFromString(s); return p }
func elevate(args string) error {
	exe, e := os.Executable()
	if e != nil {
		return e
	}
	info := shellInfo{Mask: 0x40 | 0x100, Verb: ptr("runas"), File: ptr(exe), Parameters: ptr(args), Show: 1}
	info.Size = uint32(unsafe.Sizeof(info))
	r, _, e := windows.NewLazySystemDLL("shell32.dll").NewProc("ShellExecuteExW").Call(uintptr(unsafe.Pointer(&info)))
	if r == 0 {
		return e
	}
	defer windows.CloseHandle(info.Process)
	if _, e = windows.WaitForSingleObject(info.Process, windows.INFINITE); e != nil {
		return e
	}
	var code uint32
	if windows.GetExitCodeProcess(info.Process, &code) != nil || code != 0 {
		return failed
	}
	return nil
}
func run() error {
	pf, e := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, 0)
	if e != nil {
		return e
	}
	dir := filepath.Join(pf, name)
	token := windows.GetCurrentProcessToken()
	if token.IsElevated() {
		if len(os.Args) == 3 && os.Args[1] == "install" {
			return install(dir, os.Args[2])
		}
		if len(os.Args) == 2 && os.Args[1] == "repair" {
			return repair(dir)
		}
		if len(os.Args) == 2 && os.Args[1] == "remove" {
			return uninstall(dir)
		}
		return errors.New("start normally, not as administrator")
	}
	u, e := token.GetTokenUser()
	if e != nil {
		return e
	}
	action := "install"
	_, installed := os.Stat(filepath.Join(dir, "identity.json"))
	if len(os.Args) > 1 {
		action = os.Args[1]
	} else {
		return dashboard(dir, "open")
	}
	if action == "diagnose" || action == "uninstall-ui" || action == "ui-test" {
		return dashboard(dir, action)
	}
	if action == "remote" {
		return remote()
	}
	if action == "manage" && installed == nil {
		if _, err := os.Stat(filepath.Join(dir, "scripts", "pc-web.mjs")); os.IsNotExist(err) {
			action = "repair"
		}
	}
	if action == "install" {
		if e = elevate("install " + u.User.Sid.String()); e != nil {
			return e
		}
		action = "register"
	}
	client := func(a string) error {
		cmd := exec.Command(filepath.Join(dir, "node.exe"), "scripts/pc-client.mjs", a)
		if a == "manage" {
			cmd = exec.Command(filepath.Join(dir, "node.exe"), "scripts/pc-web.mjs")
		}
		cmd.Dir = dir
		cmd.Stdin = os.Stdin
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		return cmd.Run()
	}
	switch action {
	case "repair":
		if e = elevate("repair"); e != nil {
			return e
		}
		return client("manage")
	case "remove":
		return elevate("remove")
	case "register":
		if e = client("register"); e != nil {
			fmt.Println("Service installed. Retry Codex registration with register.")
		}
		return client("manage")
	case "manage", "unregister":
		return client(action)
	}
	return failed
}
func main() {
	e := run()
	if e != nil {
		fmt.Println("\nRelayVault:", e)
	}
	if !windows.GetCurrentProcessToken().IsElevated() && len(os.Args) > 1 && os.Args[1] != "ui-test" && os.Args[1] != "diagnose" && os.Args[1] != "uninstall-ui" && os.Args[1] != "manage" {
		fmt.Println("Press Enter to close.")
		fmt.Scanln()
	}
	if e != nil {
		os.Exit(1)
	}
}
