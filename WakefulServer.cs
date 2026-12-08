using System.Diagnostics;
using System.Net;
using System.Net.Sockets;

var requestedPort = 8765;
var noBrowser = false;
for (var index = 0; index < args.Length; index++)
{
    if (args[index] == "--no-browser") noBrowser = true;
    else if (args[index] == "--port" && index + 1 < args.Length
             && int.TryParse(args[++index], out var port) && port >= 0 && port <= 65535)
        requestedPort = port;
    else if (args[index] == "--help")
    {
        Console.WriteLine("WakefulServer [--port 0-65535] [--no-browser]");
        return 0;
    }
    else
    {
        Console.Error.WriteLine("Use --port 0-65535 and/or --no-browser.");
        return 2;
    }
}

IEnumerable<int> candidates = requestedPort == 0 ? new[] { 0 }
    : Enumerable.Range(requestedPort, Math.Min(21, 65536 - requestedPort)).Append(0);
WebApplication? app = null;
foreach (var candidate in candidates)
{
    var builder = WebApplication.CreateBuilder(new WebApplicationOptions
    {
        Args = Array.Empty<string>(),
        ContentRootPath = AppContext.BaseDirectory,
        WebRootPath = Path.Combine(AppContext.BaseDirectory, "wwwroot"),
    });
    builder.Logging.ClearProviders();
    builder.WebHost.ConfigureKestrel(options => options.Listen(IPAddress.Loopback, candidate));
    var attempt = builder.Build();
    attempt.Use(async (context, next) =>
    {
        context.Response.Headers["Cache-Control"] = "no-store";
        await next();
    });
    attempt.UseDefaultFiles();
    attempt.UseStaticFiles();
    try
    {
        await attempt.StartAsync();
        app = attempt;
        break;
    }
    catch (Exception error) when (AddressInUse(error))
    {
        await attempt.DisposeAsync();
    }
    catch (Exception error)
    {
        await attempt.DisposeAsync();
        Console.Error.WriteLine($"Wakeful could not start: {error.Message}");
        return 1;
    }
}
if (app is null)
{
    Console.Error.WriteLine("No local port is available.");
    return 1;
}
var url = app.Urls.Single();
if (requestedPort != 0 && new Uri(url).Port != requestedPort)
    Console.WriteLine($"Port {requestedPort} is occupied; using port {new Uri(url).Port}.");
Console.WriteLine($"Wakeful is running at {url}");
Console.WriteLine("Press Ctrl+C to stop it.");
if (!noBrowser)
{
    try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
    catch { Console.WriteLine($"Open {url} in your browser."); }
}
try { await app.WaitForShutdownAsync(); }
finally { await app.DisposeAsync(); }
return 0;

static bool AddressInUse(Exception error)
{
    for (Exception? current = error; current is not null; current = current.InnerException)
        if (current is Microsoft.AspNetCore.Connections.AddressInUseException
            || current is SocketException socket && socket.SocketErrorCode == SocketError.AddressAlreadyInUse)
            return true;
    return false;
}
