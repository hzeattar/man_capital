@echo off
rem Puts the local system online through a free Cloudflare quick tunnel. Keep both windows open.
cd /d "%~dp0"
where node >nul 2>nul || (echo Install Node.js 22.13 or newer first. & pause & exit /b 1)
if not exist cloudflared.exe curl.exe -L -f -o cloudflared.exe https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe
if not exist cloudflared.exe (echo Download failed. Check the internet connection. & pause & exit /b 1)
start "hesabat-server" cmd /k "set SECURE_COOKIE=1&& set TRUST_PROXY=cloudflare&& node server.js"
echo.
echo Your public link is the https://....trycloudflare.com line below. It changes every time.
echo.
cloudflared.exe tunnel --url http://localhost:3000
pause
