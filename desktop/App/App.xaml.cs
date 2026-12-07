using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;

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
                foreach (var view in new[] { "bin", "disk", "backup", "cloud" })
                {
                    var scene = window.PrepareRenderCheck(view);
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
        MainWindow = new MainWindow();
        MainWindow.Show();
    }
}