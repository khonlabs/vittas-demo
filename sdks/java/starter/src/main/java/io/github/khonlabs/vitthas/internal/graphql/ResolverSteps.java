package io.github.khonlabs.vitthas.internal.graphql;

import graphql.ExecutionResult;
import graphql.GraphQLError;
import graphql.execution.ExecutionStepInfo;
import graphql.execution.ResultPath;
import graphql.execution.instrumentation.InstrumentationContext;
import graphql.execution.instrumentation.InstrumentationState;
import graphql.execution.instrumentation.SimplePerformantInstrumentation;
import graphql.execution.instrumentation.parameters.InstrumentationCreateStateParameters;
import graphql.execution.instrumentation.parameters.InstrumentationExecuteOperationParameters;
import graphql.execution.instrumentation.parameters.InstrumentationExecutionParameters;
import graphql.execution.instrumentation.parameters.InstrumentationFieldFetchParameters;
import graphql.language.Field;
import graphql.language.OperationDefinition;
import graphql.schema.DataFetcher;
import graphql.schema.DataFetchingEnvironment;
import io.github.khonlabs.vitthas.internal.core.Failure;
import io.github.khonlabs.vitthas.internal.core.Job;
import io.github.khonlabs.vitthas.internal.core.Layer;
import io.github.khonlabs.vitthas.internal.core.Names;
import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.core.Step;
import io.github.khonlabs.vitthas.internal.core.StepOptions;
import io.opentelemetry.api.common.Attributes;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Measures the methods that find the value of a field, such as those with {@code @QueryMapping}.
 */
final class ResolverSteps extends SimplePerformantInstrumentation {

  private static final String NATIVE = "GraphQL resolver";

  /** What GraphQL and Spring call an exception that the app did not turn into an answer. */
  private static final Set<String> UNEXPECTED = Set.of("DataFetchingException", "INTERNAL_ERROR");

  /**
   * One operation.
   *
   * @param around what the request was doing when the operation started
   * @param thrown the exceptions of resolvers, by the field that they were for
   */
  private record Execution(Step around, Map<ResultPath, Throwable> thrown)
      implements InstrumentationState {}

  @Override
  public InstrumentationState createState(InstrumentationCreateStateParameters parameters) {
    return new Execution(Step.current(), new ConcurrentHashMap<>());
  }

  /** Every operation has the same URL, so the request is known by its operation. */
  @Override
  public InstrumentationContext<ExecutionResult> beginExecuteOperation(
      InstrumentationExecuteOperationParameters parameters, InstrumentationState state) {
    Safely.run(() -> {
      OperationDefinition operation = parameters.getExecutionContext().getOperationDefinition();
      String type = operation.getOperation().name().toLowerCase(Locale.ROOT);
      String name = nameOf(operation);
      Attributes attributes = Attributes.of(Names.GRAPHQL_TYPE, type, Names.GRAPHQL_NAME, name);
      ((Execution) state).around().describeEntry(type + " " + name, attributes);
    });
    return super.beginExecuteOperation(parameters, state);
  }

  /** One without a name is known by the first field that it asks for. */
  private static String nameOf(OperationDefinition operation) {
    if (operation.getName() != null) {
      return operation.getName();
    }
    return operation.getSelectionSet().getSelectionsOfType(Field.class).stream()
        .findFirst()
        .map(Field::getName)
        .orElse("anonymous");
  }

  @Override
  public DataFetcher<?> instrumentDataFetcher(
      DataFetcher<?> resolver,
      InstrumentationFieldFetchParameters parameters,
      InstrumentationState state) {
    // Most fields only read a property of an object that another resolver found
    if (parameters.isTrivialDataFetcher()) {
      return resolver;
    }
    return field -> resolve(resolver, field, (Execution) state);
  }

  private static Object resolve(
      DataFetcher<?> resolver, DataFetchingEnvironment field, Execution execution)
      throws Exception {
    ExecutionStepInfo info = field.getExecutionStepInfo();
    boolean isRoot = info.getPath().getLevel() == 1;
    String name = info.getObjectType().getName() + "." + field.getField().getName();
    if (Step.isInside()) {
      StepOptions options = StepOptions.of(name, Layer.HANDLER, NATIVE);
      // The others are asked once for every item of a list
      return Step.start(isRoot ? options : options.lazy())
          .run(() -> resolver.get(field), thrown -> judge(thrown, info.getPath(), execution));
    }
    // Over a WebSocket there is no request around it
    return isRoot
        ? Job.run(StepOptions.of(name, Layer.JOB, NATIVE), () -> resolver.get(field))
        : resolver.get(field);
  }

  /** Whether an exception is a failure shows in the error that the app makes of it. */
  private static Failure judge(Throwable thrown, ResultPath path, Execution execution) {
    execution.thrown().put(path, thrown);
    return Failure.unless(() -> !execution.thrown().containsKey(path), thrown);
  }

  @Override
  public CompletableFuture<ExecutionResult> instrumentExecutionResult(
      ExecutionResult result,
      InstrumentationExecutionParameters parameters,
      InstrumentationState state) {
    Safely.run(() -> settle(result, (Execution) state));
    return super.instrumentExecutionResult(result, parameters, state);
  }

  /** An error goes into the answer, which has status 200. */
  private static void settle(ExecutionResult result, Execution execution) {
    for (GraphQLError error : result.getErrors()) {
      if (error.getPath() == null) {
        continue;
      }
      ResultPath path = ResultPath.fromList(error.getPath());
      if (UNEXPECTED.contains(String.valueOf(error.getErrorType()))) {
        Throwable thrown = execution.thrown().get(path);
        if (thrown != null) {
          execution.around().failEntry(thrown);
        }
      } else {
        execution.thrown().remove(path);
      }
    }
  }
}
