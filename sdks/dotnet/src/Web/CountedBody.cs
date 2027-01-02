using System.IO.Pipelines;
using KhonLabs.VittasSdk.Core;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;

namespace KhonLabs.VittasSdk.Web;

/// <summary>
/// Counts how large an answer is and notes when it leaves the app, because the server does not say. Everything else goes on
/// to the server.
/// </summary>
/// <remarks>The compression of ASP.NET Core takes the same place in the same way.</remarks>
internal sealed class CountedBody(IHttpResponseBodyFeature server, Exchange exchange) : IHttpResponseBodyFeature
{
    private Stream? stream;
    private PipeWriter? writer;

    public static void Count(HttpContext context, Exchange exchange)
    {
        if (context.Features.Get<IHttpResponseBodyFeature>() is { } server)
        {
            context.Features.Set<IHttpResponseBodyFeature>(new CountedBody(server, exchange));
        }
    }

    public Stream Stream => stream ??= new CountedStream(server.Stream, exchange);

    public PipeWriter Writer => writer ??= new CountedWriter(server.Writer, exchange);

    public void DisableBuffering() => server.DisableBuffering();

    public Task StartAsync(CancellationToken cancellationToken = default) => server.StartAsync(cancellationToken);

    public Task CompleteAsync()
    {
        exchange.Sends();
        return server.CompleteAsync();
    }

    public Task SendFileAsync(string path, long offset, long? count, CancellationToken cancellationToken = default)
    {
        var size = Safely.Get(
            () => count ?? (new FileInfo(path) is { Exists: true } file ? file.Length - offset : 0),
            0
        );
        exchange.Sends(size);
        return Work.Follow(
            server.SendFileAsync(path, offset, count, cancellationToken),
            thrown => exchange.Wrote(thrown == null ? size : 0)
        );
    }

    private sealed class CountedWriter(PipeWriter server, Exchange exchange) : PipeWriter
    {
        public override bool CanGetUnflushedBytes => server.CanGetUnflushedBytes;

        public override long UnflushedBytes => server.UnflushedBytes;

        public override void Advance(int bytes)
        {
            server.Advance(bytes);
            exchange.Wrote(bytes);
        }

        public override Memory<byte> GetMemory(int sizeHint = 0) => server.GetMemory(sizeHint);

        public override Span<byte> GetSpan(int sizeHint = 0) => server.GetSpan(sizeHint);

        public override ValueTask<FlushResult> FlushAsync(CancellationToken cancellationToken = default)
        {
            exchange.Sends();
            return server.FlushAsync(cancellationToken);
        }

        public override ValueTask<FlushResult> WriteAsync(
            ReadOnlyMemory<byte> source,
            CancellationToken cancellationToken = default
        )
        {
            exchange.Sends(source.Length);
            exchange.Wrote(source.Length);
            return server.WriteAsync(source, cancellationToken);
        }

        public override void CancelPendingFlush() => server.CancelPendingFlush();

        public override void Complete(Exception? exception = null) => server.Complete(exception);

        public override ValueTask CompleteAsync(Exception? exception = null) => server.CompleteAsync(exception);
    }

    private sealed class CountedStream(Stream server, Exchange exchange) : Stream
    {
        public override bool CanRead => server.CanRead;
        public override bool CanSeek => server.CanSeek;
        public override bool CanTimeout => server.CanTimeout;
        public override bool CanWrite => server.CanWrite;
        public override long Length => server.Length;
        public override int ReadTimeout
        {
            get => server.ReadTimeout;
            set => server.ReadTimeout = value;
        }
        public override int WriteTimeout
        {
            get => server.WriteTimeout;
            set => server.WriteTimeout = value;
        }
        public override long Position
        {
            get => server.Position;
            set => server.Position = value;
        }

        public override void Flush()
        {
            exchange.Sends();
            server.Flush();
        }

        public override Task FlushAsync(CancellationToken cancellationToken)
        {
            exchange.Sends();
            return server.FlushAsync(cancellationToken);
        }

        public override int Read(byte[] buffer, int offset, int count) => server.Read(buffer, offset, count);

        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
            server.ReadAsync(buffer, offset, count, cancellationToken);

        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) =>
            server.ReadAsync(buffer, cancellationToken);

        public override long Seek(long offset, SeekOrigin origin) => server.Seek(offset, origin);

        public override void SetLength(long value) => server.SetLength(value);

        public override void Write(byte[] buffer, int offset, int count)
        {
            exchange.Sends(count);
            server.Write(buffer, offset, count);
            exchange.Wrote(count);
        }

        public override void Write(ReadOnlySpan<byte> buffer)
        {
            exchange.Sends(buffer.Length);
            server.Write(buffer);
            exchange.Wrote(buffer.Length);
        }

        public override void WriteByte(byte value)
        {
            exchange.Sends(1);
            server.WriteByte(value);
            exchange.Wrote(1);
        }

        public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken)
        {
            exchange.Sends(count);
            exchange.Wrote(count);
            return server.WriteAsync(buffer, offset, count, cancellationToken);
        }

        public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default)
        {
            exchange.Sends(buffer.Length);
            exchange.Wrote(buffer.Length);
            return server.WriteAsync(buffer, cancellationToken);
        }

        // The base class would call `Write` for these, which the server refuses unless the app allows it
        public override IAsyncResult BeginWrite(byte[] buffer, int offset, int count, AsyncCallback? callback, object? state)
        {
            exchange.Sends(count);
            exchange.Wrote(count);
            return server.BeginWrite(buffer, offset, count, callback, state);
        }

        public override void EndWrite(IAsyncResult asyncResult) => server.EndWrite(asyncResult);

        // `CopyTo` of the base class ends up in the methods above
    }
}
