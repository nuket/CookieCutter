# Bundles the extension for the Chrome Web Store and addons.mozilla.org.
# package.py does the work (see its header); this runs it with whichever
# Python 3 this machine has.
#
#   .\package.ps1
#
# If PowerShell refuses to run scripts here, either of these does the same:
#   powershell -ExecutionPolicy Bypass -File package.ps1
#   python package.py

$script = Join-Path $PSScriptRoot 'package.py'

# "python3" can be a stub that only points at the Microsoft Store, so each
# candidate is tried rather than merely looked up.
foreach ($candidate in @(@('py', '-3'), @('python'), @('python3'))) {
    $exe  = $candidate[0]
    $pre  = @($candidate | Select-Object -Skip 1)
    if (-not (Get-Command $exe -ErrorAction SilentlyContinue)) { continue }
    & $exe @pre -c 'import sys; sys.exit(sys.version_info < (3, 7))' 2>$null
    if ($LASTEXITCODE -eq 0) {
        & $exe @pre $script @args
        exit $LASTEXITCODE
    }
}

Write-Host 'error: Python 3 not found. Install it from python.org, then run this again.' -ForegroundColor Red
exit 1
