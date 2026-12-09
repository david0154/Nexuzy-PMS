# Allows Nexuzy PMS to accept connections from private networks.
#
# Windows opens a firewall rule for one exact executable path. The rule must
# point at the node.exe this PMS actually runs (the bundled runtime under
# <install>\node\node.exe), not the system Node.js install; otherwise every
# phone is blocked while the same URL still works on the hotel computer.
#
# Run through enable-lan-firewall.bat, the in-app "Allow this app through"
# button, or "Run with PowerShell" as Administrator.
param(
  [int]$StaffPort = 5056,
  [int]$GuestPort = 3030
)

$ErrorActionPreference = 'Stop'
$ruleName = 'Nexuzy PMS LAN (Node.js)'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Error 'This script must be run as Administrator. Right-click and choose "Run with PowerShell" or use enable-lan-firewall.bat.'
  exit 1
}

# 1. The bundled runtime next to this script's parent folder (the installer).
# 2. Any node.exe process already serving Nexuzy PMS (an unpacked/portable copy).
# 3. Whatever "node" resolves to on PATH, as a last resort.
$node = $null
$bundled = Join-Path (Split-Path $PSScriptRoot -Parent) 'node\node.exe'
if (Test-Path $bundled) {
  $node = (Resolve-Path $bundled).Path
}
if (-not $node) {
  try {
    $running = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction Stop |
      Where-Object { $_.CommandLine -and $_.CommandLine -like '*server\index.js' } |
      Select-Object -First 1
    if ($running -and $running.ExecutablePath -and (Test-Path $running.ExecutablePath)) {
      $node = $running.ExecutablePath
    }
  } catch { }
}
if (-not $node) {
  try { $node = (Get-Command node -ErrorAction Stop).Source } catch { Write-Warning 'Node.js was not found; only the DNS port rules are applied.' }
}

if ($node) {
  $existing = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
  if ($existing) {
    # Windows frequently labels a working hotel LAN as "Public" when it has no
    # internet gateway, so the rule covers every profile. Nexuzy PMS still
    # rejects every non-private client address inside the application.
    Set-NetFirewallRule -DisplayName $ruleName -Enabled True -Action Allow -Profile Any | Out-Null
    $current = ($existing | Get-NetFirewallApplicationFilter).Program
    if ($current -ne $node) {
      $existing | Get-NetFirewallApplicationFilter | Set-NetFirewallApplicationFilter -Program $node | Out-Null
      Write-Host "Updated firewall rule to the running runtime: $node"
    } else {
      Write-Host "Firewall rule already points at this runtime: $node"
    }
  } else {
    New-NetFirewallRule `
      -DisplayName $ruleName `
      -Direction Inbound `
      -Program $node `
      -Protocol TCP `
      -Action Allow `
      -Profile Any `
      -Description 'Nexuzy PMS local-network access. Only the app process is opened; the app rejects public IP clients.' | Out-Null
    Write-Host "Created firewall rule: $ruleName"
  }

  # UDP is only used by the built-in DNS server, but covering both protocols on
  # the program rule keeps staff, guest and DNS traffic on one path.
  $udpRule = 'Nexuzy PMS LAN (Node.js UDP)'
  $udp = Get-NetFirewallRule -DisplayName $udpRule -ErrorAction SilentlyContinue
  if ($udp) {
    Set-NetFirewallRule -DisplayName $udpRule -Enabled True -Action Allow -Profile Any | Out-Null
    $currentUdp = ($udp | Get-NetFirewallApplicationFilter).Program
    if ($currentUdp -ne $node) {
      $udp | Get-NetFirewallApplicationFilter | Set-NetFirewallApplicationFilter -Program $node | Out-Null
    }
  } else {
    New-NetFirewallRule `
      -DisplayName $udpRule `
      -Direction Inbound `
      -Program $node `
      -Protocol UDP `
      -Action Allow `
      -Profile Any `
      -Description 'Nexuzy PMS local-network access (UDP, built-in DNS).' | Out-Null
  }
  Write-Host "Node.js runtime allowed: $node"
}

# Port rules are independent of the node.exe path. A rule that points at the
# wrong runtime (for example the system Node.js install) silently blocks every
# phone while this computer still works, so the ports are opened as well.
$ports = @($StaffPort, $GuestPort) | Where-Object { $_ -ge 1024 -and $_ -le 65535 } | Sort-Object -Unique
if ($ports.Count -gt 0) {
  $portRule = 'Nexuzy PMS Ports (TCP)'
  $existingPort = Get-NetFirewallRule -DisplayName $portRule -ErrorAction SilentlyContinue
  if ($existingPort) {
    Set-NetFirewallRule -DisplayName $portRule -Enabled True -Action Allow -Profile Any | Out-Null
    $existingPort | Get-NetFirewallPortFilter | Set-NetFirewallPortFilter -LocalPort $ports -Protocol TCP | Out-Null
    Write-Host "Updated firewall port rule for: $($ports -join ', ')"
  } else {
    New-NetFirewallRule `
      -DisplayName $portRule `
      -Direction Inbound `
      -Protocol TCP `
      -LocalPort $ports `
      -Action Allow `
      -Profile Any `
      -Description 'Nexuzy PMS staff and guest portal ports. Internal hotel LAN only.' | Out-Null
    Write-Host "Created firewall port rule for: $($ports -join ', ')"
  }
}

# The built-in DNS server needs UDP and TCP 53. These rules are separate from
# the program rules so they also cover a router that forwards DNS to this host.
foreach ($protocol in @('UDP', 'TCP')) {
  $dnsRule = "Nexuzy PMS DNS ($protocol 53)"
  if (-not (Get-NetFirewallRule -DisplayName $dnsRule -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule `
      -DisplayName $dnsRule `
      -Direction Inbound `
      -Protocol $protocol `
      -LocalPort 53 `
      -Action Allow `
      -Profile Any `
      -Description 'Nexuzy PMS built-in DNS server on the private hotel network.' | Out-Null
    Write-Host "Created firewall rule: $dnsRule"
  } else {
    Set-NetFirewallRule -DisplayName $dnsRule -Enabled True -Action Allow -Profile Any | Out-Null
    Write-Host "Firewall rule already exists and is enabled: $dnsRule"
  }
}

Write-Host ''
Write-Host 'Next steps:'
Write-Host '1. Enable LAN sharing inside Nexuzy PMS > Settings > Local Network.'
Write-Host '2. Use Settings > Local Network > "QR for every network" and scan the card that matches the phone Wi-Fi.'
Write-Host '3. Start the built-in DNS server there and point the router DHCP DNS at this computer.'
Write-Host ''
Write-Host 'Do not create a router port-forward. This server is for the private LAN only.'
