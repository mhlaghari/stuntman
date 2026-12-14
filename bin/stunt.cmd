@echo off
if /i "%~1"=="issue" goto :issue
echo stunt.cmd: only "issue"; run other verbs from Git Bash. >&2
exit /b 2
:issue
python "%~dp0stuntman_issues.py" %*
exit /b %errorlevel%