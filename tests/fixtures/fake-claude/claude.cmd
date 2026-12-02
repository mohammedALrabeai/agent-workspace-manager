@echo off
rem Windows launcher of the FAKE Claude Code CLI (tests only). Requires node on PATH.
setlocal
node "%~dp0fake-claude.mjs" %*
exit /b %ERRORLEVEL%
