//go:build windows

package main

import (
	_ "embed"
	"fmt"
	"golang.org/x/sys/windows"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// Generated from the signed updater file list when building the installer.
//
//go:embed remote-files.txt
var remoteFiles string

func remoteFile(path string) bool {
	return strings.HasPrefix(path, "node_modules/") || path == "node.exe" || path == "NODE-LICENSE" || strings.Contains("\n"+remoteFiles, "\n"+path+"\n")
}

// The per-user client uses the existing HTTPS device enrollment and updater.
// Never run it elevated or take over another registration.
func remote() error {
	base, e := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
	if e != nil {
		return e
	}
	dir := filepath.Join(base, "RelayVaultRemote")
	if _, e = os.Lstat(filepath.Join(base, "RelayVault", "device.dpapi")); !os.IsNotExist(e) {
		return fmt.Errorf("existing device detected; use its original client")
	}
	fmt.Print("Vault HTTPS origin: ")
	var origin string
	fmt.Scanln(&origin)
	u, e := url.Parse(origin)
	if e != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || strings.TrimSuffix(origin, "/") != "https://"+u.Host {
		return failed
	}
	if e = os.Mkdir(dir, 0700); e != nil {
		return e
	}
	if e = extract(dir, true); e != nil {
		os.RemoveAll(dir)
		return e
	}
	cmd := exec.Command(filepath.Join(dir, "node.exe"), "scripts/windows.mjs", "setup")
	cmd.Env = append(os.Environ(), "RELAY_SETUP_ORIGIN="+origin)
	cmd.Dir = dir
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if e = cmd.Run(); e != nil {
		if _, err := os.Lstat(filepath.Join(base, "RelayVault", "device.dpapi")); os.IsNotExist(err) {
			os.RemoveAll(dir)
		}
		return e
	}
	return nil
}
