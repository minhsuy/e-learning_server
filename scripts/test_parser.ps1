$files = @(
    "d:\e-learning-project\e-learning_server\scripts\install_build_tools_and_pgvector.ps1",
    "d:\e-learning-project\e-learning_server\scripts\build_and_install_pgvector.ps1"
)

foreach ($filePath in $files) {
    Write-Host "`nChecking file: $filePath"
    $errors = $null
    $tokens = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($filePath, [ref]$tokens, [ref]$errors)

    if ($errors.Count -eq 0) {
        Write-Host "  -> PARSER PASS: No syntax errors found." -ForegroundColor Green
    } else {
        Write-Host "  -> PARSER FAIL: $($errors.Count) error(s) found:" -ForegroundColor Red
        foreach ($err in $errors) {
            Write-Host "     Line $($err.Extent.StartLineNumber), Col $($err.Extent.StartColumnNumber): $($err.Message)" -ForegroundColor Red
        }
    }
}
