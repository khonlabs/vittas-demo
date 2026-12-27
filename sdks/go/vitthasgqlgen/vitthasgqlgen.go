// Package vitthasgqlgen measures the resolvers of a GraphQL server that gqlgen made.
package vitthasgqlgen

import (
	"context"
	"errors"

	"github.com/99designs/gqlgen/graphql"
	"github.com/vektah/gqlparser/v2/ast"
	"github.com/vektah/gqlparser/v2/gqlerror"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/core"
)

// Tracer names every request after its operation, and measures each resolver of the app.
//
//	server := handler.New(graph.NewExecutableSchema(config))
//	server.Use(vitthasgqlgen.Tracer{})
type Tracer struct{}

var _ interface {
	graphql.HandlerExtension
	graphql.OperationInterceptor
	graphql.ResponseInterceptor
	graphql.FieldInterceptor
} = Tracer{}

// ExtensionName is what gqlgen calls this extension.
func (Tracer) ExtensionName() string { return "Vitthas" }

// Validate accepts every schema.
func (Tracer) Validate(graphql.ExecutableSchema) error { return nil }

// InterceptOperation runs once for every operation.
func (Tracer) InterceptOperation(ctx context.Context, next graphql.OperationHandler) graphql.ResponseHandler {
	operationOf(ctx).Describe(ctx)
	return next(ctx)
}

// InterceptResponse runs once for an answer, and for every event of a subscription.
func (Tracer) InterceptResponse(ctx context.Context, next graphql.ResponseHandler) (response *graphql.Response) {
	// The answer to a query that does not fit the schema
	if !graphql.HasOperationContext(ctx) || graphql.GetOperationContext(ctx).Operation == nil {
		return next(ctx)
	}
	operation := operationOf(ctx)
	// This one mostly waits for the next event
	if operation.Kind == string(ast.Subscription) {
		return next(ctx)
	}
	operation.Run(ctx, func(ctx context.Context) { response = next(ctx) })
	return response
}

// InterceptField runs for every field, and most of them only read a value of a struct.
func (Tracer) InterceptField(ctx context.Context, next graphql.Resolver) (result any, err error) {
	field := graphql.GetFieldContext(ctx)
	if !field.IsResolver {
		return next(ctx)
	}
	isRoot := field.Parent == nil || field.Parent.Parent == nil
	options := core.StepOptions{Name: field.Object + "." + field.Field.Name, Layer: core.Handler, Native: "GraphQL resolver",
		// A field is resolved once for every item of a list
		Lazy: !isRoot}
	err = operationOf(ctx).Resolve(ctx, options, isAnswer, func(ctx context.Context) error {
		result, err = next(ctx)
		return err
	})
	return result, err
}

func operationOf(ctx context.Context) core.Operation {
	asked := graphql.GetOperationContext(ctx).Operation
	operation := core.Operation{Kind: string(asked.Operation), Name: asked.Name}
	if operation.Name == "" && len(asked.SelectionSet) > 0 {
		if field, ok := asked.SelectionSet[0].(*ast.Field); ok {
			operation.Name = field.Name
		}
	}
	return operation
}

// `gqlerror.Errorf("no such order")` is made for the caller. One that wraps another error only adds where it happened.
func isAnswer(err error) bool {
	var made *gqlerror.Error
	return errors.As(err, &made) && made.Err == nil
}
