using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using RestoreGate.Core;

namespace RestoreGate.Desktop;

public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs args)
    {
        base.OnStartup(args);
        if (args.Args is ["--render-check", var folder])
        {
            try
            {
                Directory.CreateDirectory(folder);
                var window = new MainWindow();
                foreach (var view in new[] { "bin", "disk", "image", "backup", "coverage", "cloud" })
                {
                    var scene = window.PrepareRenderCheck(view, view == "coverage" ? CoverageFixture(folder) : null);
                    scene.Measure(new Size(1140, 740));
                    scene.Arrange(new Rect(0, 0, 1140, 740));
                    scene.UpdateLayout();
                    var image = new RenderTargetBitmap(1140, 740, 96, 96, PixelFormats.Pbgra32);
                    image.Render(scene);
                    var png = new PngBitmapEncoder();
                    png.Frames.Add(BitmapFrame.Create(image));
                    using var output = File.OpenWrite(Path.Combine(folder, view + ".png"));
                    png.Save(output);
                }
                Shutdown(0);
            }
            catch (Exception error)
            {
                File.WriteAllText(Path.Combine(folder, "render-error.txt"), error.Message);
                Shutdown(1);
            }
            return;
        }
        var workArea = SystemParameters.WorkArea;
        MainWindow = new MainWindow();
        MainWindow.Width = Math.Max(MainWindow.MinWidth, Math.Min(MainWindow.Width, workArea.Width));
        MainWindow.Height = Math.Max(MainWindow.MinHeight, Math.Min(MainWindow.Height, workArea.Height));
        MainWindow.Show();
    }

    private static (CoverageResult Result, string Source, BackupSnapshot Backup) CoverageFixture(string folder)
    {
        var fixture = Directory.CreateDirectory(Path.Combine(folder, "coverage-" + Guid.NewGuid().ToString("N")));
        var source = fixture.CreateSubdirectory("source").FullName;
        var storage = fixture.CreateSubdirectory("storage").FullName;
        File.WriteAllText(Path.Combine(source, "invoice.txt"), "original invoice");
        File.WriteAllText(Path.Combine(source, "project.txt"), "saved draft");
        var snapshot = Backups.Create(source, storage);
        File.WriteAllText(Path.Combine(source, "project.txt"), "newer draft");
        File.WriteAllText(Path.Combine(source, "notes.txt"), "new notes");
        var result = BackupCoverage.Check(source, snapshot.Folder);
        if (result.Files.Count != 3 || result.Matched != 1 ||
            result.Files.Single(file => file.RelativePath == "project.txt").Status != CoverageStatus.DifferentVersion ||
            result.Files.Single(file => file.RelativePath == "notes.txt").Status != CoverageStatus.NoCopy)
            throw new InvalidOperationException("The packaged app did not find the expected backup coverage.");
        return (result, source, snapshot);
    }
}
