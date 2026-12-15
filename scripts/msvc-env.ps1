# Prepara el compilador de Visual Studio para Rust cuando las Build Tools solo
# traen la variante Hostx86 (Rust no la encuentra solo). Uso:  . .\scripts\msvc-env.ps1
$vs = 'C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools'
$msvc = Get-ChildItem "$vs\VC\Tools\MSVC" -Directory | Sort-Object Name -Descending | Select-Object -First 1 -ExpandProperty FullName
$kits = 'C:\Program Files (x86)\Windows Kits\10'
$sdk = Get-ChildItem "$kits\Lib" -Directory | Sort-Object Name -Descending | Select-Object -First 1 -ExpandProperty Name

$hostDir = if (Test-Path "$msvc\bin\Hostx64\x64\link.exe") { "$msvc\bin\Hostx64\x64" } else { "$msvc\bin\Hostx86\x64;$msvc\bin\Hostx86\x86" }
$env:Path = "$env:USERPROFILE\.cargo\bin;$hostDir;$kits\bin\$sdk\x64;" + $env:Path
$env:LIB = "$msvc\lib\x64;$kits\Lib\$sdk\um\x64;$kits\Lib\$sdk\ucrt\x64"
$env:INCLUDE = "$msvc\include;$kits\Include\$sdk\ucrt;$kits\Include\$sdk\um;$kits\Include\$sdk\shared;$kits\Include\$sdk\winrt"
Write-Host "MSVC: $msvc  ·  Windows SDK: $sdk"
