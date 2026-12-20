//go:build windows

package main

import (
	_ "embed"
	"golang.org/x/sys/windows"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

//go:embed dashboard.ps1
var dashboardCode string

func dashboard(dir, mode string) error {
	root, err := windows.GetWindowsDirectory()
	if err != nil {
		return err
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	if mode == "open" || mode == "uninstall-ui" {
		windows.NewLazySystemDLL("kernel32.dll").NewProc("FreeConsole").Call()
	}
	cmd := exec.Command(filepath.Join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoProfile", "-NonInteractive", "-STA", "-Command", "$ErrorActionPreference='Stop'; $reader=[IO.StreamReader]::new([Console]::OpenStandardInput(),[Text.Encoding]::UTF8); & ([ScriptBlock]::Create($reader.ReadToEnd()))")
	cmd.Stdin = strings.NewReader(dashboardCode)
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW}
	cmd.Env = append(os.Environ(), "RV_SETUP="+exe, "RV_PC="+dir, "RV_MODE="+mode, "PSModulePath="+filepath.Join(root, "System32", "WindowsPowerShell", "v1.0", "Modules"))
	if mode == "diagnose" || mode == "ui-test" {
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
	}
	return cmd.Run()
}
