@echo off
chcp 65001 >nul
powershell -NoLogo -NoExit -ExecutionPolicy Bypass -File "%~dp0Start-Magpie-Mobile-Relay.ps1"
