# Words from the picture of a window, with the text recognition that comes with Windows 10 and later. Nothing leaves this
# computer. Loaded by windows-worker.ps1; the languages are those the person has installed. windows-words.cs makes the
# picture easy to read and finds what was passed over.
$script:readers = $null
$script:await = $null

function Wait-Runtime($operation, [type]$type) {
  $task = $script:await.MakeGenericMethod($type).Invoke($null, @($operation))
  if (-not $task.Wait(8000)) { throw (New-Object CuaError 'os_cua_timeout', 'The text recognition of Windows did not answer in time.') }
  return , $task.Result
}

function Get-Readers {
  if ($null -ne $script:readers) { return , $script:readers }
  Import-Engine 'windows-words' @('windows-words.cs')
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  foreach ($name in 'Windows.Media.Ocr.OcrEngine', 'Windows.Graphics.Imaging.BitmapDecoder', 'Windows.Graphics.Imaging.SoftwareBitmap', 'Windows.Storage.Streams.IRandomAccessStream') {
    [void][type]::GetType("$name, Windows.Foundation, ContentType=WindowsRuntime", $true)
  }
  $script:await = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
  $found = New-Object System.Collections.ArrayList
  $own = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  if ($null -ne $own) { [void]$found.Add($own) }
  foreach ($language in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) {
    if ($found.Count -ge 3) { break }
    if (@($found | Where-Object { $_.RecognizerLanguage.LanguageTag -eq $language.LanguageTag }).Count -eq 0) { [void]$found.Add([Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)) }
  }
  $script:readers = $found
  return , $found
}

# Lines of words of one page for every language: text, x, y, width, height in the pixels of the page.
function Read-Page([byte[]]$page, $readers) {
  $all = New-Object System.Collections.ArrayList; $memory = New-Object IO.MemoryStream (, $page)
  try {
    $decoder = Wait-Runtime ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync([IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($memory))) ([Windows.Graphics.Imaging.BitmapDecoder])
    $picture = Wait-Runtime ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    foreach ($reader in $readers) {
      $seen = Wait-Runtime ($reader.RecognizeAsync($picture)) ([Windows.Media.Ocr.OcrResult]); $lines = New-Object System.Collections.ArrayList
      foreach ($line in $seen.Lines) {
        $words = New-Object System.Collections.ArrayList
        foreach ($word in $line.Words) { $at = $word.BoundingRect; [void]$words.Add([object[]]@([string]$word.Text, [int]$at.X, [int]$at.Y, [int]$at.Width, [int]$at.Height)) }
        [void]$lines.Add($words)
      }
      [void]$all.Add($lines)
    }
  } finally { $memory.Dispose() }
  return , $all
}

function Read-Words([string]$windowId) {
  $readers = Get-Readers
  $shot = [Cua]::Screenshot($windowId, $null, $false, 0, 0, 0, 0); $bounds = $shot['bounds']
  # Letters are read best at the size they have on a screen of double density.
  $factor = [Math]::Max(0.2, [Math]::Min(2.0 / [Cua]::Density($windowId), 3600.0 / [Math]::Max([int]$shot['width'], [int]$shot['height'])))
  $pages = Read-Page ([XnWords]::Even([Convert]::FromBase64String($shot['pngBase64']), $factor)) $readers
  $known = New-Object 'System.Collections.Generic.List[int]'
  foreach ($lines in $pages) { foreach ($line in $lines) { foreach ($word in $line) { $known.AddRange([int[]]@($word[1], $word[2], $word[3], $word[4])) } } }
  $rest = [XnWords]::Rest($known.ToArray())
  if ($null -ne $rest) {
    $rows = [XnWords]::Rows; $again = Read-Page $rest $readers
    for ($i = 0; $i -lt $readers.Count; $i++) {
      foreach ($line in $again[$i]) {
        # Read three times alike, or it was a picture and no word.
        $count = $line.Count / 3; if ($count -lt 1 -or $line.Count % 3 -ne 0) { continue }
        $alike = $true; for ($k = 0; $k -lt $count; $k++) { if ($line[$k][0] -cne $line[$k + $count][0] -or $line[$k][0] -cne $line[$k + 2 * $count][0]) { $alike = $false } }
        if (-not $alike -or (@($line | Select-Object -First $count | ForEach-Object { $_[0] }) -join '').Length -lt 2) { continue }
        $middle = $line[0][2] + $line[0][4] / 2
        for ($r = 0; $r -lt $rows.Count; $r += 8) {
          if ($middle -lt $rows[$r] -or $middle -ge $rows[$r + 1]) { continue }
          $words = New-Object System.Collections.ArrayList
          for ($k = 0; $k -lt $count; $k++) { [void]$words.Add([object[]]@($line[$k][0], ($rows[$r + 4] + $line[$k][1] - $rows[$r + 2]), $rows[$r + 5], $line[$k][3], $rows[$r + 7])) }
          [void]$pages[$i].Add($words); break
        }
      }
    }
  }
  # From the page that was read back to the window.
  $across = [double]$bounds['w'] / [XnWords]::Width; $down = [double]$bounds['h'] / [XnWords]::Height; $readings = New-Object System.Collections.ArrayList
  for ($i = 0; $i -lt $readers.Count; $i++) {
    foreach ($line in $pages[$i]) { foreach ($word in $line) { $word[1] = [int]($word[1] * $across); $word[2] = [int]($word[2] * $down); $word[3] = [int]($word[3] * $across); $word[4] = [int]($word[4] * $down) } }
    [void]$readings.Add(@{ language = [string]$readers[$i].RecognizerLanguage.LanguageTag; lines = $pages[$i] })
  }
  return @{ bounds = $bounds; readings = $readings }
}
