using Microsoft.Win32;
using RestoreGate.Core;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;

namespace RestoreGate.Desktop;

public partial class MainWindow : Window
{
    private CancellationTokenSource? operation;
    private ICollectionView? recycleView;
    private string? sourceFolder, storageFolder, lastOutput;
    private BackupSnapshot? coverageBackup;
    private VerifiedRestore? verifiedRestore;
    private int coverageMatches;
    private int? unreadableBackups;
    private RecoveryCommand? recovery;
    private bool diskScanRunning;
    private bool imageScanRunning;
    private bool ready;

    public MainWindow()
    {
        InitializeComponent();
        ready = true;
        UpdateBackupActions();
        ModeInput.SelectedIndex = 0;
        RefreshDrives();
        Closing += (_, args) =>
        {
            if (operation is null) return;
            args.Cancel = true;
            operation.Cancel();
            SetStatus(imageScanRunning ? "Close PhotoRec to cancel the scan, then close RestoreGate."
                : "Cancelling the current operation. Close the app after it finishes.");
        };
    }

    internal FrameworkElement PrepareRenderCheck(string view, (CoverageResult Result, string Source, BackupSnapshot Backup)? coverage = null)
    {
        var selected = view switch
        {
            "disk" or "image" => DiskNav, "backup" or "coverage" => BackupNav, "cloud" => CloudNav, _ => BinNav,
        };
        selected.IsChecked = true;
        Navigate(selected, new RoutedEventArgs());
        ImageRecoveryPanel.IsExpanded = view == "image";
        if (coverage is { } check) ShowCoverage(check.Result, check.Source, check.Backup);
        if (view == "bin")
        {
            BinItems.ItemsSource = new DeletedItem[]
            {
                new(@"C:\Users\Example\Documents\January invoice.pdf", 24550, new(2026, 1, 15, 10, 5, 0, TimeSpan.Zero), false, ""),
                new(@"C:\Users\Example\Pictures\Product photos", 0, new(2026, 1, 15, 9, 20, 0, TimeSpan.Zero), true, ""),
            };
            SetStatus("Sample preview · 2 Recycle Bin entries.");
        }
        return Scene;
    }

    private void SetStatus(string message) => Status.Text = message;
    private void Navigate(object sender, RoutedEventArgs args)
    {
        var panel = sender == DiskNav ? (FrameworkElement)DiskPanel :
            sender == BackupNav ? BackupPanel : sender == CloudNav ? CloudPanel : BinPanel;
        foreach (var view in new FrameworkElement[] { BinPanel, DiskPanel, BackupPanel, CloudPanel })
            view.Visibility = view == panel ? Visibility.Visible : Visibility.Collapsed;
        SetStatus(panel == DiskPanel ? "Select a different drive for your recovered files." :
            panel == BackupPanel ? "Choose a current folder or a backup location to get started." :
            panel == CloudPanel ? "Open the cloud workbench to inspect a report." : "Scan for items in your Recycle Bin.");
    }

    private string? Pick(string title, string? startIn = null)
    {
        var dialog = new OpenFolderDialog { Title = title };
        if (Directory.Exists(startIn)) dialog.InitialDirectory = startIn;
        return dialog.ShowDialog(this) == true ? dialog.FolderName : null;
    }

    private async Task Work<T>(string status, Func<CancellationToken, T> action, Action<T> done,
        Action<Exception>? failed = null)
    {
        if (operation is not null) return;
        using var task = new CancellationTokenSource();
        operation = task;
        Workspace.IsEnabled = false;
        CancelTask.Visibility = BusyBar.Visibility = Visibility.Visible;
        ResultButton.Visibility = Visibility.Collapsed;
        SetStatus(status);
        try
        {
            done(await Task.Run(() => action(task.Token), task.Token));
        }
        catch (OperationCanceledException) { SetStatus("Cancelled. Incomplete copies stay marked .pending."); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException or
            InvalidOperationException or InvalidDataException or System.Text.Json.JsonException or System.Security.SecurityException)
        {
            failed?.Invoke(error);
            SetStatus(error.Message);
        }
        finally
        {
            operation = null;
            Workspace.IsEnabled = true;
            CancelTask.Visibility = BusyBar.Visibility = Visibility.Collapsed;
        }
    }

    private void ShowOutput(CopyResult result)
    {
        SetResultFolder(result.OutputFolder);
        SetStatus($"{result.Files:N0} files copied. {result.SkippedLinks:N0} links skipped. {result.OutputFolder}");
    }

    private void SetResultFolder(string folder)
    {
        lastOutput = folder;
        ResultButton.ToolTip = folder;
        ResultButton.Visibility = Visibility.Visible;
    }

    private async void ScanBin(object sender, RoutedEventArgs args) =>
        await Work("Reading Recycle Bin entries…", RecycleBin.ScanCurrentUser, scan =>
        {
            recycleView = CollectionViewSource.GetDefaultView(scan.Items);
            recycleView.Filter = candidate => candidate is DeletedItem item &&
                (string.IsNullOrWhiteSpace(SearchInput.Text) ||
                 item.OriginalPath.Contains(SearchInput.Text.Trim(), StringComparison.CurrentCultureIgnoreCase));
            BinItems.ItemsSource = recycleView;
            SetStatus($"{scan.Items.Count:N0} items found. {scan.Skipped:N0} skipped. {scan.UnreadableLocations:N0} locations unreadable.");
        });

    private void FilterBin(object sender, TextChangedEventArgs args) => recycleView?.Refresh();

    private async void RecoverBin(object sender, RoutedEventArgs args)
    {
        var selected = BinItems.SelectedItems.Cast<DeletedItem>().ToArray();
        if (selected.Length == 0) { SetStatus("Select one or more items."); return; }
        if (Pick("Choose a folder for recovered copies") is { } folder)
            await Work("Recovering the selected items…", token => RecycleBin.Restore(selected, folder, token), ShowOutput);
    }

    private void RefreshDrives()
    {
        var oldSource = (SourceDrive.SelectedItem as LocalDrive)?.Letter;
        var oldDestination = (DestinationDrive.SelectedItem as LocalDrive)?.Letter;
        var drives = PermanentRecovery.Drives();
        SourceDrive.ItemsSource = DestinationDrive.ItemsSource = drives;
        SourceDrive.SelectedItem = drives.FirstOrDefault(drive => drive.Letter == oldSource) ?? drives.FirstOrDefault();
        DestinationDrive.SelectedItem = drives.FirstOrDefault(drive => drive.Letter == oldDestination &&
            drive.Letter != (SourceDrive.SelectedItem as LocalDrive)?.Letter);
        EngineLabel.Text = PermanentRecovery.IsInstalled ? "Microsoft Windows File Recovery is available." :
            "Install Microsoft Windows File Recovery to scan a drive.";
        UpdateCommand();
    }

    private void RefreshDrivesClick(object sender, RoutedEventArgs args) => RefreshDrives();
    private void UpdateCommandEvent(object sender, SelectionChangedEventArgs args) => UpdateCommand();
    private void UpdateFilter(object sender, TextChangedEventArgs args) => UpdateCommand();
    private void UpdateDiskOptions(object sender, RoutedEventArgs args) => UpdateCommand();

    private void UpdateCommand()
    {
        if (!ready) return;
        recovery = null;
        if (SourceDrive.SelectedItem is LocalDrive source && DestinationDrive.SelectedItem is LocalDrive destination)
        {
            try
            {
                var mode = ModeInput.SelectedIndex == 1 ? ScanMode.Extensive : ScanMode.Regular;
                if (mode == ScanMode.Regular && !source.Format.Equals("NTFS", StringComparison.OrdinalIgnoreCase))
                    throw new ArgumentException("Choose Extensive mode for a non-NTFS source.");
                var recycle = EmptiedBin.IsChecked == true;
                var filter = recycle ? PermanentRecovery.EmptiedBinFilter(DiskFilter.Text) : DiskFilter.Text;
                recovery = PermanentRecovery.Build(source.Letter, destination.Letter, mode, filter);
                CommandHint.Text = recycle
                    ? "Results may have Windows names starting with $R. Look in the Recovery folder on the destination drive."
                    : "Results go to a Recovery folder on the destination drive.";
            }
            catch (ArgumentException error) { CommandHint.Text = error.Message; }
            catch (InvalidOperationException error) { CommandHint.Text = error.Message; }
        }
        else CommandHint.Text = "Select two different local drives. Connect a USB drive if only one is available.";
        CommandPreview.Text = recovery?.PowerShellCommand ?? "";
        CommandButton.IsEnabled = recovery is not null;
        StartScan.IsEnabled = !diskScanRunning && recovery is not null && PermanentRecovery.IsInstalled;
    }

    private async void StartDiskRecovery(object sender, RoutedEventArgs args)
    {
        if (recovery is not { } command || diskScanRunning) return;
        var exFatSource = SourceDrive.SelectedItem is LocalDrive source &&
            source.Format.Equals("exFAT", StringComparison.OrdinalIgnoreCase);
        diskScanRunning = true;
        StartScan.IsEnabled = false;
        PhotoRecHelp.Visibility = Visibility.Collapsed;
        try
        {
            using var process = PermanentRecovery.Start(command);
            SetDiskStatus("Check the Windows File Recovery window for confirmation and results.");
            await process.WaitForExitAsync();
            var exitCode = process.ExitCode;
            SetDiskStatus(PermanentRecovery.DescribeExit(exitCode));
            if (exFatSource && exitCode != 0) PhotoRecHelp.Visibility = Visibility.Visible;
        }
        catch (Win32Exception error) when (error.NativeErrorCode == 1223)
        { SetDiskStatus("Windows recovery launch was cancelled."); }
        catch (Win32Exception)
        { SetDiskStatus("Windows could not launch the tool. Copy the command and use administrator PowerShell."); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidOperationException)
        { SetDiskStatus(error.Message); }
        finally
        {
            diskScanRunning = false;
            UpdateCommand();
        }
    }

    private void SetDiskStatus(string message)
    {
        DiskScanStatus.Text = message;
        if (DiskPanel.Visibility == Visibility.Visible && operation is null) SetStatus(message);
    }

    private void OpenPhotoRec(object sender, RoutedEventArgs args) =>
        Open("https://www.cgsecurity.org/testdisk_doc/photorec.html");

    private void DownloadPhotoRec(object sender, RoutedEventArgs args) => Open(ImageRecovery.DownloadUrl);

    private async void ScanExFatImage(object sender, RoutedEventArgs args)
    {
        if (diskScanRunning)
        {
            SetStatus("Finish the Windows File Recovery scan before scanning an image.");
            return;
        }
        var source = new OpenFileDialog { Title = "Choose a detached exFAT image", Filter = "Disk images|*.img;*.dd;*.vhd" };
        if (source.ShowDialog(this) != true) return;
        var executable = new OpenFileDialog { Title = "Choose PhotoRec from a trusted package", Filter = "PhotoRec|photorec_win.exe" };
        if (executable.ShowDialog(this) != true) return;
        if (Pick("Choose a folder for PhotoRec results") is not { } destination) return;
        var type = (ImageFileType)ImageType.SelectedIndex;
        imageScanRunning = true;
        try
        {
            await Work("PhotoRec is scanning the exFAT image…",
                token => ImageRecovery.Recover(executable.FileName, source.FileName, destination, type, token).GetAwaiter().GetResult(),
                result =>
                {
                    SetResultFolder(result.OutputFolder);
                    SetStatus(result.Candidates == 0
                        ? "PhotoRec finished without finding files of the selected type."
                        : $"PhotoRec found {result.Candidates:N0} candidate files. Check their contents before relying on them.");
                });
        }
        finally { imageScanRunning = false; }
    }

    private async void VerifyRecoveredFile(object sender, RoutedEventArgs args)
    {
        var expected = OriginalHash.Text.Trim();
        RecoveredFileResult.Text = "";
        if (expected.Length != 64 || !expected.All(char.IsAsciiHexDigit))
        {
            SetStatus("Enter the original file's 64-character SHA-256 hash.");
            OriginalHash.Focus();
            return;
        }
        var picker = new OpenFileDialog { Title = "Choose a recovered file to verify" };
        if (DestinationDrive.SelectedItem is LocalDrive destination) picker.InitialDirectory = destination.Letter + @"\";
        if (picker.ShowDialog(this) != true) return;
        await Work("Reading and hashing the recovered file…",
            token => PermanentRecovery.VerifyFile(picker.FileName, expected, token), result =>
            {
                var outcome = result.Matches ? "Matches the original hash" : "Does not match the original hash";
                RecoveredFileResult.Text = $"{outcome}\n{result.Name} · {result.Bytes:N0} bytes\nSHA-256 {result.Sha256}";
                SetStatus(outcome);
            });
    }

    private void CopyDiskCommand(object sender, RoutedEventArgs args)
    {
        if (recovery is null) return;
        try
        {
            PermanentRecovery.CheckDrives(recovery);
            Clipboard.SetText(recovery.PowerShellCommand);
            SetStatus("Command copied. Run it in administrator PowerShell.");
        }
        catch (System.Runtime.InteropServices.ExternalException)
        { SetStatus("Clipboard unavailable. You can select the command in the preview."); }
        catch (InvalidOperationException error) { SetStatus(error.Message); }
    }

    private void ChooseSource(object sender, RoutedEventArgs args)
    {
        if (Pick("Choose the current folder to back up or check", sourceFolder) is not { } folder) return;
        BackupSource.Text = sourceFolder = folder;
        ResetCoverage();
    }
    private async void ChooseStorage(object sender, RoutedEventArgs args)
    {
        var startIn = storageFolder ?? (sourceFolder is { } source ? Path.GetDirectoryName(source) : null);
        if (Pick("Choose the folder where your backups are kept", startIn) is not { } folder) return;
        BackupStorage.Text = storageFolder = folder;
        await UpdateBackups(preserveSelection: false);
        if (sourceFolder is null && RestoreBackupButton.IsEnabled) RestoreBackupButton.Focus();
    }
    private async void RefreshBackups(object sender, RoutedEventArgs args) => await UpdateBackups();
    private async Task UpdateBackups(bool preserveSelection = true)
    {
        if (storageFolder is not { } folder) { SetStatus("Choose backup storage first."); return; }
        var selectedFolder = preserveSelection ? (BackupItems.SelectedItem as BackupSnapshot)?.Folder : null;
        unreadableBackups = null;
        BackupItems.ItemsSource = null;
        ResetCoverage();
        await Work("Finding completed backups…", token => Backups.List(folder, token), result =>
        {
            unreadableBackups = result.Unreadable;
            BackupItems.ItemsSource = result.Snapshots;
            BackupItems.SelectedItem = result.Snapshots.Count == 1 ? result.Snapshots[0]
                : result.Snapshots.FirstOrDefault(backup => backup.Folder == selectedFolder);
            UpdateBackupActions();
            var backupLabel = result.Snapshots.Count == 1 ? "backup" : "backups";
            SetStatus(result.Snapshots.Count == 0
                ? result.Unreadable == 0 ? "No backups found in this location." : "No readable backups found."
                : $"{result.Snapshots.Count:N0} completed {backupLabel}.");
        });
    }

    private void BackupSelectionChanged(object sender, SelectionChangedEventArgs args)
    {
        if (ready) UpdateBackupActions();
    }

    private void UpdateBackupActions()
    {
        var showingBackups = CoverageView.Visibility != Visibility.Visible;
        var hasSelection = BackupItems.SelectedItem is BackupSnapshot;
        CreateBackupButton.IsEnabled = sourceFolder is not null && storageFolder is not null;
        RefreshBackupsButton.IsEnabled = storageFolder is not null;
        CheckCoverageButton.IsEnabled = showingBackups && sourceFolder is not null && hasSelection;
        RestoreBackupButton.IsEnabled = showingBackups && hasSelection;
        var hasBackups = BackupItems.Items.Count > 0;
        var warning = unreadableBackups switch
        {
            1 => "1 backup could not be read. ",
            > 1 => $"{unreadableBackups:N0} backups could not be read. ",
            _ => "",
        };
        var nextStep = storageFolder is not null && !hasBackups && unreadableBackups is null
            ? "Choose Refresh list to read this backup location, or choose a different location."
            : !hasBackups && unreadableBackups is > 0 ? "Check the backup location or choose a different one."
            : hasBackups && !hasSelection ? "Select a backup from the list to check or restore it."
            : hasSelection && sourceFolder is null ? "Choose Restore whole backup to copy the saved files into a new folder."
            : sourceFolder is null && storageFolder is null ? "Choose a current folder to make a backup, or choose a backup location to restore files."
            : sourceFolder is null ? "Choose the current folder you want to back up."
            : storageFolder is null ? "Choose where your backups are saved, or an empty folder to create one."
            : !hasBackups ? "For a first backup, choose Create backup."
            : "Choose Check backup to see which current files have an exact saved copy.";
        BackupGuide.Text = warning + nextStep;
    }

    private void ResetCoverage()
    {
        coverageBackup = null;
        coverageMatches = 0;
        TestRestoreButton.IsEnabled = false;
        CoverageView.Visibility = Visibility.Collapsed;
        CoverageItems.ItemsSource = null;
        CoverageSummary.Text = "";
        CoverageSourceIdentity.Text = CoverageSnapshotIdentity.Text = "";
        CoverageSnapshotIdentity.ToolTip = null;
        CoverageStorageNote.Text = "";
        CoverageRestoreResult.Text = "";
        CoverageRestoreResult.Visibility = Visibility.Collapsed;
        verifiedRestore = null;
        SaveReceiptButton.Visibility = Visibility.Collapsed;
        BackupForm.Visibility = BackupItems.Visibility = Visibility.Visible;
        UpdateBackupActions();
    }

    private void ShowBackups(object sender, RoutedEventArgs args)
    {
        ResetCoverage();
        CheckCoverageButton.Focus();
        SetStatus("Choose what to do with the selected backup.");
    }

    private async void CheckCoverage(object sender, RoutedEventArgs args)
    {
        if (sourceFolder is not { } source || BackupItems.SelectedItem is not BackupSnapshot backup) return;
        var progress = new Progress<int>(count =>
        {
            if (operation is not null) SetStatus($"Checking backup coverage… {count:N0} files checked.");
        });
        await Work("Checking current files against the selected backup…",
            token => BackupCoverage.Check(source, backup.Folder, token, progress), result =>
            {
                coverageBackup = backup;
                ShowCoverage(result, source, backup);
            });
        if (CoverageView.Visibility == Visibility.Visible && !TestRestoreButton.Focus())
            CoverageItems.Focus();
    }

    private void ShowCoverage(CoverageResult result, string source, BackupSnapshot backup)
    {
        coverageMatches = result.Matched;
        CoverageItems.ItemsSource = result.Files;
        var skipped = result.SkippedLinks == 0 ? "" : $" {result.SkippedLinks:N0} links skipped.";
        CoverageSummary.Text = result.Files.Count == 0
            ? $"No regular files to check.{skipped}"
            : $"{result.Matched:N0} of {result.Files.Count:N0} current files have an exact saved copy.{skipped}";
        CoverageSourceIdentity.Text = $"Current folder · {source}";
        CoverageSnapshotIdentity.Text = $"Saved backup · {backup.VersionFolderName}";
        CoverageSnapshotIdentity.ToolTip = backup.Folder;
        CoverageStorageNote.Text = result.VolumeRelationship switch
        {
            BackupVolumeRelationship.SameVolume => "Both folders are on the same Windows volume. A storage failure could affect both copies.",
            BackupVolumeRelationship.DifferentVolumes => "The folders are on different Windows volumes. They may still share a physical drive.",
            _ => "Windows could not compare the storage volumes for these folders.",
        };
        BackupForm.Visibility = BackupItems.Visibility = Visibility.Collapsed;
        CoverageView.Visibility = Visibility.Visible;
        if (coverageBackup is not null && result.Files.FirstOrDefault(file => file.Status == CoverageStatus.Match) is { } firstMatch)
        {
            CoverageItems.SelectedItem = firstMatch;
            CoverageItems.CurrentItem = firstMatch;
            CoverageItems.ScrollIntoView(firstMatch);
        }
        UpdateCoverageSelection();
        UpdateBackupActions();
        SetStatus(result.Files.Count == 0 ? "No file coverage was verified."
            : result.Matched != result.Files.Count || result.SkippedLinks != 0
                ? "Review unmatched or skipped items before cleaning up this folder."
                : "Every checked file matched the selected backup.");
    }

    private void CoverageSelectionChanged(object sender, SelectionChangedEventArgs args)
    {
        if (ready) UpdateCoverageSelection();
    }

    private void UpdateCoverageSelection()
    {
        var count = CoverageItems.SelectedItems.Count;
        var onlyMatches = count > 0 && CoverageItems.SelectedItems.Cast<CoverageFile>().All(row => row.Status == CoverageStatus.Match);
        TestRestoreButton.IsEnabled = coverageBackup is not null && onlyMatches;
        CoverageSelectionGuide.Text = coverageMatches == 0 ? "A restore test needs at least one verified match."
            : count == 0 ? "Select a verified match to test restoring it."
            : !onlyMatches ? "Select only verified matches to run a restore test."
            : $"{count:N0} selected. Test restore makes separate copies and checks their contents.";
    }

    private async void TestRestoreSelection(object sender, RoutedEventArgs args)
    {
        if (!TestRestoreButton.IsEnabled || sourceFolder is not { } source || coverageBackup is not { } backup) return;
        var selected = CoverageItems.SelectedItems.Cast<CoverageFile>().ToArray();
        if (Pick("Choose a separate folder for the test copies", Path.GetDirectoryName(source)) is not { } destination) return;
        CoverageRestoreResult.Visibility = Visibility.Collapsed;
        verifiedRestore = null;
        SaveReceiptButton.Visibility = Visibility.Collapsed;
        await Work($"Checking and restoring {selected.Length:N0} selected files…",
            token => BackupCoverage.RestoreSelectionVerified(source, backup.Folder, destination, selected, token), verified =>
            {
                verifiedRestore = verified;
                var result = verified.Copy;
                SetResultFolder(result.OutputFolder);
                CoverageRestoreResult.Text = result.Files == 1 ? "Last test passed. The restored copy matches the original."
                    : $"Last test passed. All {result.Files:N0} restored copies match the originals.";
                CoverageRestoreResult.Visibility = Visibility.Visible;
                SaveReceiptButton.Visibility = Visibility.Visible;
                SetStatus("Test copies saved.");
            }, failed: error =>
            {
                if (error is not (InvalidDataException or System.Text.Json.JsonException)) return;
                ResetCoverage();
                BackupGuide.Text = "The previous results are out of date. Choose Check backup to see which files match now.";
            });
        if (CoverageView.Visibility == Visibility.Collapsed)
            CheckCoverageButton.Focus();
    }

    private async void SaveRestoreReceipt(object sender, RoutedEventArgs args)
    {
        if (verifiedRestore is not { } verified) return;
        var picker = new SaveFileDialog
        {
            Title = "Save a restore verification receipt",
            Filter = "Verification receipt (*.json)|*.json",
            FileName = "RestoreGate-verification.json",
            InitialDirectory = verified.Copy.OutputFolder,
            OverwritePrompt = false,
        };
        if (picker.ShowDialog(this) != true) return;
        var path = picker.FileName;
        await Work("Saving the verification receipt…", token =>
        {
            verified.Receipt.Save(path, token);
            return path;
        }, _ => SetStatus("Verification receipt saved."));
        SetResultFolder(verified.Copy.OutputFolder);
    }

    private async void CheckRestoreReceipt(object sender, RoutedEventArgs args)
    {
        var picker = new OpenFileDialog
        {
            Title = "Choose a restore verification receipt",
            Filter = "Verification receipt (*.json)|*.json",
        };
        if (picker.ShowDialog(this) != true ||
            Pick("Choose the folder containing the restored copies", Path.GetDirectoryName(picker.FileName)) is not { } folder)
            return;
        var path = picker.FileName;
        await Work("Checking the files listed in the receipt…", token => RestoreReceipt.Verify(path, folder, token),
            result => SetStatus($"Receipt check · {result.Matched:N0} match, {result.Changed:N0} changed, " +
                $"{result.Missing:N0} missing, {result.Unreadable:N0} unreadable."));
    }

    private async void CreateBackup(object sender, RoutedEventArgs args)
    {
        if (sourceFolder is not { } source || storageFolder is not { } destination)
        { SetStatus("Choose both a source and a backup storage folder."); return; }
        ResetCoverage();
        var progress = new Progress<int>(count => { if (operation is not null) SetStatus($"Copying and hashing files… {count:N0} copied."); });
        await Work("Creating a backup…", token => Backups.Create(source, destination, token, progress), snapshot =>
        {
            var previous = (BackupItems.ItemsSource as IEnumerable<BackupSnapshot>) ?? [];
            BackupItems.ItemsSource = new[] { snapshot }.Concat(previous).ToArray();
            BackupItems.SelectedIndex = 0;
            ShowOutput(new(snapshot.Folder, snapshot.ItemCount, snapshot.Manifest.SkippedLinks));
        });
    }

    private async void RestoreBackup(object sender, RoutedEventArgs args)
    {
        if (BackupItems.SelectedItem is not BackupSnapshot backup) { SetStatus("Select a completed backup."); return; }
        var startIn = storageFolder is { } storage ? Path.GetDirectoryName(storage) : null;
        if (Pick("Choose a folder for restored copies", startIn) is not { } destination) return;
        var progress = new Progress<int>(count => { if (operation is not null) SetStatus($"Restoring files… {count:N0} verified."); });
        await Work("Verifying and restoring the backup…", token => Backups.Restore(backup.Folder, destination, token, progress), ShowOutput);
    }

    private void Cancel(object sender, RoutedEventArgs args)
    {
        operation?.Cancel();
        SetStatus(imageScanRunning ? "Close PhotoRec to stop the scan." : "Cancelling…");
    }
    private void OpenOutput(object sender, RoutedEventArgs args) { if (lastOutput is not null) Open(lastOutput); }
    private void OpenMicrosoft(object sender, RoutedEventArgs args) => Open(PermanentRecovery.HelpUrl);
    private void OpenCloudGuide(object sender, RoutedEventArgs args) =>
        Open("https://github.com/krishna28004/restoregate/blob/main/docs/cloud-review.md");

    private void OpenCloud(object sender, RoutedEventArgs args)
    {
        var viewer = Path.Combine(AppContext.BaseDirectory, "CloudReview.html");
        if (File.Exists(viewer)) Open(viewer);
        else SetStatus("Build the desktop distribution to include the offline cloud workbench.");
    }
    private void Open(string target)
    {
        try { using var process = Process.Start(new ProcessStartInfo(target) { UseShellExecute = true }); }
        catch (Win32Exception error) { SetStatus(error.Message); }
    }
}
