@echo off
rem Publishes this web map folder: commits everything and force-pushes a single commit, so the repository only ever
rem holds the latest map (old map images don't pile up in the history). Started by MapFrontiers after each export;
rem you can also double-click it.
setlocal
cd /d "%~dp0"
echo ==== %date% %time% >> publish.log
where git >nul 2>nul
if errorlevel 1 (
  echo git was not found. Install Git for Windows from https://git-scm.com/ >> publish.log
  exit /b 1
)
git remote get-url origin >nul 2>nul
if errorlevel 1 (
  echo No GitHub repository set. In this folder run: git remote add origin https://github.com/YOU/REPO.git >> publish.log
  exit /b 1
)
git add -A >> publish.log 2>&1
git rev-parse --verify HEAD >nul 2>nul
if errorlevel 1 goto firstcommit
git diff --cached --quiet
if not errorlevel 1 (
  rem Nothing new to commit, but still push: an earlier push may have failed.
  echo Nothing changed since the last commit. >> publish.log
  goto push
)
git -c user.name="MapFrontiers" -c user.email="webmap@localhost" commit -q --amend -m "Web map" >> publish.log 2>&1
goto push
:firstcommit
git -c user.name="MapFrontiers" -c user.email="webmap@localhost" commit -q -m "Web map" >> publish.log 2>&1
:push
git push -q --force origin HEAD >> publish.log 2>&1
if errorlevel 1 (
  echo Push failed: see the lines above. >> publish.log
  exit /b 1
)
echo Published. >> publish.log
exit /b 0
