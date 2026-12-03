param([string]$Dir)
Add-Type -AssemblyName System.Speech
$script = Get-Content -Raw -Encoding UTF8 (Join-Path $Dir 'script.json') | ConvertFrom-Json
$audio = Join-Path $Dir 'audio'
New-Item -ItemType Directory -Force -Path $audio | Out-Null
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice('Microsoft Helena Desktop')
$s.Rate = -1
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(22050, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
for ($i = 0; $i -lt $script.scenes.Count; $i++) {
  $ph = $script.scenes[$i].phrases
  for ($j = 0; $j -lt $ph.Count; $j++) {
    $path = Join-Path $audio ("s{0}p{1}.wav" -f $i, $j)
    $s.SetOutputToWaveFile($path, $fmt)
    $s.Speak($ph[$j].say)
    $s.SetOutputToNull()
  }
}
$s.Dispose()
Write-Output 'voz generada'
