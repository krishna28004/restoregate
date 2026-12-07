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
    private RecoveryCommand? recovery;
    private bool ready;

    public MainWindow()
    {
        InitializeComponent();
        ready = true;
        ModeInput.SelectedIndex = 0;
        RefreshDrives();
        Closing += (_, args) =>
        {
            if (operation is null) return;
            args.Cancel = true;
            operation.Cancel();
            SetStatus("Cancelling the current operation. Close the app after it finishes.");
        };
    }

    internal FrameworkElement PrepareRenderCheck(string view)
    {
        var selected = view switch
        {
            "disk" => DiskNav, "backup" => BackupNav, "cloud" => CloudNav, _ => BinNav,
        };
        selected.IsChecked = true;
        Navigate(selected, new RoutedEventArgs());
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
            panel == BackupPanel ? "Choose the source and storage folders." :
            panel == CloudPanel ? "Open the cloud workbench to inspect a report." : "Scan for items in your Recycle Bin.");
    }

    private string? Pick(string title)
    {
        var dialog = new OpenFolderDialog { Title = title };
        return dialog.ShowDialog(this) == true ? dialog.FolderName : null;
    }

    private async Task Work<T>(string status, Func<CancellationToken, T> action, Action<T> done)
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
        lastOutput = result.OutputFolder;
        ResultButton.Visibility = Visibility.Visible;
        SetStatus($"{result.Files:N0} files copied. {result.SkippedLinks:N0} links skipped. {result.OutputFolder}");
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
                recovery = PermanentRecovery.Build(source.Letter, destination.Letter, mode, DiskFilter.Text);
                CommandHint.Text = "Results go to a Recovery folder on the destination drive.";
            }
            catch (ArgumentException error) { CommandHint.Text = error.Message; }
        }
        else CommandHint.Text = "Select two different local drives. Connect a USB drive if only one is available.";
        CommandPreview.Text = recovery?.PowerShellCommand ?? "";
        CommandButton.IsEnabled = recovery is not null;
        StartScan.IsEnabled = recovery is not null && PermanentRecovery.IsInstalled;
    }

    private void StartDiskRecovery(object sender, RoutedEventArgs args)
    {
        if (recovery is null) return;
        try
        {
            PermanentRecovery.Start(recovery);
            SetStatus("Check the Windows File Recovery window for confirmation and results.");
        }
        catch (Win32Exception error) when (error.NativeErrorCode == 1223)
        { SetStatus("Windows recovery launch was cancelled."); }
        catch (Win32Exception)
        { SetStatus("Windows could not launch the tool. Copy the command and use administrator PowerShell."); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidOperationException)
        { SetStatus(error.Message); }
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
        if (Pick("Choose a folder to back up") is { } folder) BackupSource.Text = sourceFolder = folder;
    }
    private async void ChooseStorage(object sender, RoutedEventArgs args)
    {
        if (Pick("Choose where to store backups") is not { } folder) return;
        BackupStorage.Text = storageFolder = folder;
        await UpdateBackups();
    }
    private async void RefreshBackups(object sender, RoutedEventArgs args) => await UpdateBackups();
    private async Task UpdateBackups()
    {
        if (storageFolder is not { } folder) { SetStatus("Choose backup storage first."); return; }
        await Work("Finding completed backups…", token => Backups.List(folder, token), result =>
        {
            BackupItems.ItemsSource = result.Snapshots;
            SetStatus($"{result.Snapshots.Count:N0} complete backups. {result.Unreadable:N0} unreadable.");
        });
    }

    private async void CreateBackup(object sender, RoutedEventArgs args)
    {
        if (sourceFolder is not { } source || storageFolder is not { } destination)
        { SetStatus("Choose both a source and a backup storage folder."); return; }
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
        if (Pick("Choose a folder for restored copies") is not { } destination) return;
        var progress = new Progress<int>(count => { if (operation is not null) SetStatus($"Restoring files… {count:N0} verified."); });
        await Work("Verifying and restoring the backup…", token => Backups.Restore(backup.Folder, destination, token, progress), ShowOutput);
    }

    private void Cancel(object sender, RoutedEventArgs args) { operation?.Cancel(); SetStatus("Cancelling…"); }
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