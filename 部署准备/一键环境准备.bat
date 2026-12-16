@echo off
rem Factory system one-click environment setup (launcher)
rem This file must stay pure ASCII (Chinese comments break cmd)
title Factory System Setup
echo Starting environment setup, please click YES on the admin prompt...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0environment_setup.ps1"
