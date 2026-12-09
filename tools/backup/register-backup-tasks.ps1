# Odibrick Coordinated Encrypted Backup — Windows Task Scheduler Registration (Phase 9D.5)
# DO NOT RUN until production backup keys, credentials, and retention policy are approved.
# Schedules a SINGLE coordinated DB + R2 backup job daily at 02:00 AM Asia/Kolkata.

param(
  [string]$ScriptPath = "C:\Odibrick\tools\backup\backup-coordinated.mjs",
  [string]$ScheduleTime = "02:00AM"
)

$ErrorActionPreference = 'Stop'
$nodeExe = (Get-Command node).Source

$action = New-ScheduledTaskAction `
  -Execute $nodeExe `
  -Argument "--dns-result-order=ipv4first `"$ScriptPath`""

$trigger = New-ScheduledTaskTrigger -Daily -At $ScheduleTime
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew

Register-ScheduledTask `
  -TaskName 'Odibrick-Coordinated-Encrypted-Backup' `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Description 'Daily 02:00 AM Asia/Kolkata coordinated AES-256-GCM encrypted MySQL 8.4 + R2 backup' `
  -Force

Write-Host "Registered coordinated daily backup task at $ScheduleTime (single-instance lock enforced)."
