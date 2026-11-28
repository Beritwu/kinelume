@echo off
"%~dp0runtime\node.exe" --experimental-transform-types "%~dp0server\launch.cjs" %*
exit /b %errorlevel%
