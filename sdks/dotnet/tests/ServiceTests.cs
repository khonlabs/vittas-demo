using Tests.Harness;

namespace Tests;

/// <summary>Services that the app asks to have as steps.</summary>
public sealed class ServiceTests
{
    public interface IPrices
    {
        string Currency { get; set; }
        event Action? Changed;
        Task<int> Of(string item);
        ValueTask<int> Cached(string item);
        int Now(int one, ref int two, out int three);
        T Echo<T>(T value);
        Task Fail();
        void FailNow();
        IAsyncEnumerable<int> All();
        int WithDefault() => Now2() + 1;
        int Now2();
    }

    internal interface IHidden
    {
        Task<string> Hello();
    }

    private sealed class Hidden : IHidden
    {
        public async Task<string> Hello()
        {
            // Less than a moment would say nothing about the request
            await Task.Delay(5);
            return "hello";
        }
    }

    private sealed class Prices : IPrices, IDisposable
    {
        public static int Disposed;
        public string Currency { get; set; } = "THB";
        public event Action? Changed;

        public async Task<int> Of(string item)
        {
            await Task.Delay(2);
            Changed?.Invoke();
            return item.Length;
        }

        public ValueTask<int> Cached(string item) => new(1);

        public int Now(int one, ref int two, out int three)
        {
            two++;
            three = 9;
            return one;
        }

        public T Echo<T>(T value) => value;

        public async Task Fail()
        {
            await Task.Yield();
            throw new InvalidOperationException("no price");
        }

        public void FailNow() => throw new ArgumentException("no price now");

        public async IAsyncEnumerable<int> All()
        {
            await Task.Yield();
            yield return 1;
            yield return 2;
        }

        public int Now2() => 2;

        public void Dispose() => Disposed++;
    }

    [Fact]
    public async Task Each_method_of_a_service_is_a_step_and_answers_as_before()
    {
        await using var app = await Measured.Run(
            builder => builder.Services.AddScoped<IPrices, Prices>().TraceWithVittas<IPrices>().TraceWithVittas<IPrices>().AddSingleton<IHidden>(_ => new Hidden()).TraceWithVittas<IHidden>(),
            app =>
            {
                app.MapGet("/", async (IPrices prices, IHidden hidden) =>
                {
                    var changes = 0;
                    prices.Changed += () => changes++;
                    prices.Currency = "USD";
                    var two = 1;
                    var now = prices.Now(5, ref two, out var three);
                    var all = 0;
                    await foreach (var one in prices.All())
                    {
                        all += one;
                    }
                    return $"{await prices.Of("tea")} {await prices.Cached("x")} {now} {two} {three} {prices.Echo("e")} {prices.Currency} {changes} {all} {prices.WithDefault()} {await hidden.Hello()}";
                });
                app.MapGet("/fail", (IPrices prices) => prices.Fail());
                app.MapGet("/fail-now", (IPrices prices) => prices.FailNow());
            }
        );
        // The other test disposes one too, and may have run before
        var disposed = Prices.Disposed;
        var (answer, seen) = await app.Get("/");

        Assert.Equal("3 1 5 2 9 e USD 1 3 3 hello", await answer.Content.ReadAsStringAsync());
        Assert.Equal("GET / > route handler > ServiceTests.Prices.Of", seen.PathTo("ServiceTests.Prices.Of"));
        Assert.Equal("service", seen["ServiceTests.Prices.Of"].Get("fw.native"));
        Assert.True(seen.Has("ServiceTests.Hidden.Hello"));
        // It works while the app reads it, and not when it is called
        Assert.False(seen.Has("ServiceTests.Prices.All"));
        Assert.Equal(disposed + 1, Prices.Disposed);

        var (_, failed) = await app.Get("/fail");
        Assert.Equal("ServiceTests.Prices.Fail", failed.OnlyException.Step.Name);
        var (_, failedNow) = await app.Get("/fail-now");
        Assert.Equal("ServiceTests.Prices.FailNow", failedNow.OnlyException.Step.Name);
        Assert.Equal("no price now", failedNow.Root.Status.Message);
    }

    public interface ICold
    {
        Task Later();
    }

    private sealed class Cold : ICold
    {
        public Task Later() => new(() => { });
    }

    public interface IReader
    {
        int Length(ReadOnlySpan<char> text);
    }

    private sealed class Reader : IReader
    {
        public int Length(ReadOnlySpan<char> text) => text.Length;
    }

    public interface IOne;

    private sealed class One : IOne
    {
        public One(ITwo two) => _ = two;
    }

    public interface ITwo;

    private sealed class Two : ITwo
    {
        public Two(IOne one) => _ = one;
    }

    [Fact]
    public async Task What_only_works_without_something_around_it_goes_on_to_work()
    {
        await using var app = await Measured.Run(
            builder => builder.Services
                .AddSingleton<ICold, Cold>().TraceWithVittas<ICold>()
                .AddSingleton<IReader, Reader>().TraceWithVittas<IReader>()
                .AddSingleton<IPrices>(_ => null!).TraceWithVittas<IPrices>()
                .AddTransient<IOne, One>().TraceWithVittas<IOne>()
                .AddTransient<ITwo, Two>().TraceWithVittas<ITwo>(),
            _ => { }
        );
        var task = app.Services.GetRequiredService<ICold>().Later();
        task.Start();
        await task.WaitAsync(TimeSpan.FromSeconds(5));

        Assert.Equal(3, app.Services.GetRequiredService<IReader>().Length("tea"));
        Assert.Null(app.Services.GetService<IPrices>());
        var circle = Assert.Throws<InvalidOperationException>(() => app.Services.GetService<IOne>());
        Assert.Contains("A circular dependency was detected", circle.Message);
    }

    [Fact]
    public async Task A_service_that_cannot_be_measured_works_as_before()
    {
        await using var app = await Measured.Run(
            builder => builder.Services.AddSingleton<Prices>().TraceWithVittas<Prices>().TraceWithVittas<IPrices>(),
            app => app.MapGet("/", (Prices prices) => prices.Now2())
        );
        var (answer, _) = await app.Get("/");

        Assert.Equal("2", await answer.Content.ReadAsStringAsync());
    }
}
