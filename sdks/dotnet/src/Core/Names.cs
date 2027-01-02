namespace KhonLabs.VittasSdk.Core;

/// <summary>
/// Names of attributes. Those that start with <c>fw</c> are the same in every SDK of Vittas, and the others follow the
/// semantic conventions of OpenTelemetry.
/// </summary>
internal static class Names
{
    /// <summary>The steps, logs and metrics that the SDK makes itself.</summary>
    public const string Scope = "KhonLabs.Vittas";

    public const string Framework = "fw.name";
    public const string Layer = "fw.layer";
    public const string Native = "fw.native";
    public const string Module = "fw.module";
    public const string Invalid = "fw.invalid";
    public const string Uncaught = "fw.uncaught";

    /// <summary>When an answer that stays open began, in milliseconds since the request started.</summary>
    public const string Answered = "fw.answered_ms";

    public const string ErrorType = "error.type";
    public const string ExceptionType = "exception.type";
    public const string ExceptionMessage = "exception.message";
    public const string ExceptionStack = "exception.stacktrace";

    public const string Method = "http.request.method";
    public const string RequestSize = "http.request.body.size";
    public const string ResponseSize = "http.response.body.size";
    public const string Status = "http.response.status_code";
    public const string Route = "http.route";
    public const string Server = "server.address";
    public const string Port = "server.port";
    public const string Url = "url.full";
    public const string Path = "url.path";
    public const string Scheme = "url.scheme";

    public const string GraphQLName = "graphql.operation.name";
    public const string GraphQLType = "graphql.operation.type";

    public const string Database = "db.namespace";
    public const string DatabaseSystem = "db.system.name";
    public const string Operation = "db.operation.name";
    public const string Query = "db.query.text";
}
