package testkit;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/** Every span of one request or job. */
public record Trace(List<Span> spans) {

  /**
   * What Spring and the server do themselves, and is only sent when it took a while. That depends
   * on the machine, so no outline shows it.
   */
  private static final Pattern OF_SPRING =
      Pattern.compile(
          "write response|wait for a connection|.+ \\((path|query|body)\\)|BasicErrorController\\.error"
              + "|DefaultHandlerExceptionResolver|ResourceHttpRequestHandler"
              + "|((OpenEntityManagerInView|ConversionServiceExposing|ResourceUrlProviderExposing)"
              + "Interceptor|WebSocketUpgradeFilter)( after next\\(\\))?");

  /**
   * All that the apps in the tests do on purpose after the functions behind them takes at least
   * this long, in milliseconds. A shorter step only means that the machine was busy just then. It
   * can be the second time that a request comes by, because the server makes the page for an error
   * behind the same filters.
   */
  private static final double SHORTEST_AFTERWARDS = 3;

  public Span entry() {
    return spans.stream()
        .filter(span -> spans.stream().noneMatch(other -> other.id().equals(span.parentId())))
        .findFirst()
        .orElseThrow();
  }

  public Span find(String name) {
    return spans.stream()
        .filter(span -> span.name().equals(name))
        .findFirst()
        .orElseThrow(() -> new AssertionError("No step \"" + name + "\" in\n" + outline()));
  }

  public boolean has(String name) {
    return spans.stream().anyMatch(span -> span.name().equals(name));
  }

  /** Every exception with the step that has it, such as {@code OrderService.find: It is gone}. */
  public List<String> exceptions() {
    return spans.stream()
        .flatMap(span ->
            span.exceptions().stream()
                .map(thrown -> span.name() + ": " + thrown.get("exception.message")))
        .toList();
  }

  /** Leaves out steps of the app that are only sent when they took a while. */
  public Trace without(String... names) {
    return new Trace(spans.stream().filter(span -> !List.of(names).contains(span.name())).toList());
  }

  /** The steps the way the app shows them, one per line and indented by what they are in. */
  public String outline() {
    Map<String, List<Span>> children =
        spans.stream()
            .filter(span -> !OF_SPRING.matcher(span.name()).matches())
            .filter(span ->
                !span.name().endsWith(" after next()")
                    || span.milliseconds() >= SHORTEST_AFTERWARDS)
            .sorted(Comparator.comparingLong(Span::start))
            .collect(Collectors.groupingBy(Span::parentId));
    List<String> lines = new ArrayList<>();
    write(entry(), "", children, lines);
    return String.join("\n", lines);
  }

  private static void write(
      Span span, String indent, Map<String, List<Span>> children, List<String> lines) {
    lines.add(indent + span.layer() + " " + span.name());
    children
        .getOrDefault(span.id(), List.of())
        .forEach(child -> write(child, indent + "  ", children, lines));
  }
}
