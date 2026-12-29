import { NUGET_PACKAGE, SDK_VERSION } from '@vittas/semantics'
import type { GuideStep } from './step'

/** Each package can only come from one of both, so nobody can put another one with the same name on nuget.org. */
const config = (endpoint: string) => `<configuration>
  <packageSources>
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
    <add key="vittas" value="${endpoint}/sdk/nuget/index.json"${endpoint.startsWith('http:') ? ' allowInsecureConnections="true"' : ''} />
  </packageSources>
  <packageSourceMapping>
    <packageSource key="nuget.org">
      <package pattern="*" />
    </packageSource>
    <packageSource key="vittas">
      <package pattern="${NUGET_PACKAGE}" />
    </packageSource>
  </packageSourceMapping>
</configuration>`

export const aspnetGuide = (endpoint: string): GuideStep[] => [
  {
    title: 'Install the SDK',
    note: 'For .NET 10 and later. The file goes next to your project, and into the image if you build one with Docker. If you have one already, add the source and its package to it.',
    snippets: [
      { title: 'nuget.config', code: config(endpoint) },
      { title: 'Terminal', code: `dotnet add package ${NUGET_PACKAGE} --version ${SDK_VERSION}` },
    ],
  },
  {
    title: 'Add Vittas to your services',
    note: 'Middleware, filters, controllers, minimal APIs, SignalR, gRPC, EF Core and HttpClient are measured from here on. The SDK reads .env by itself. If you use Serilog, add Vittas after it.',
    snippets: [
      {
        title: 'Program.cs',
        code: `var builder = WebApplication.CreateBuilder(args);
builder.Services.AddVittas();`,
      },
    ],
  },
  {
    title: 'Measure your services',
    note: 'With an interface, every method becomes a step. Anywhere else, name the work yourself.',
    snippets: {
      Interface: [
        {
          title: 'Program.cs, after the service was added',
          code: `builder.Services.AddScoped<IOrderService, OrderService>();
builder.Services.TraceWithVittas<IOrderService>();`,
        },
      ],
      Code: [
        {
          title: 'OrderService.cs',
          code: `using KhonLabs;

var total = await Vittas.Trace("add up the order", () => AddUpAsync(order));`,
        },
      ],
    },
  },
]
