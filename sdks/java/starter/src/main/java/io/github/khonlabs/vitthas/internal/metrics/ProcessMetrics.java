package io.github.khonlabs.vitthas.internal.metrics;

import com.sun.management.GarbageCollectionNotificationInfo;
import com.sun.management.GarbageCollectorMXBean;
import com.sun.management.OperatingSystemMXBean;
import io.github.khonlabs.vitthas.Histogram;
import io.github.khonlabs.vitthas.internal.core.Safely;
import java.io.IOException;
import java.lang.management.ManagementFactory;
import java.lang.management.MemoryMXBean;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.management.Notification;
import javax.management.NotificationEmitter;
import javax.management.openmbean.CompositeData;

/**
 * What a slow request cannot tell about itself, because the whole process is short of something.
 */
public final class ProcessMetrics {

  /** Linux says how much memory a process holds, which Java itself does not know. */
  private static final Path STATUS = Path.of("/proc/self/status");

  private static final Pattern RESIDENT = Pattern.compile("(?m)^VmRSS:\\s+(\\d+) kB$");

  private ProcessMetrics() {}

  public static void start() {
    MemoryMXBean memory = ManagementFactory.getMemoryMXBean();
    Instruments.gauge(
        "process.memory.usage",
        "By",
        "Memory that the process holds",
        () -> residentMemory(memory));
    Instruments.gauge(
        "jvm.memory.used",
        "By",
        "Objects in the heap, also those that nothing needs any more",
        () -> memory.getHeapMemoryUsage().getUsed());
    if (ManagementFactory.getOperatingSystemMXBean() instanceof OperatingSystemMXBean system) {
      Instruments.gauge(
          "process.cpu.utilization",
          "1",
          "Share of all processors of the machine",
          () -> Math.max(system.getProcessCpuLoad(), 0));
    }
    Instruments.gauge(
        "jvm.thread.count",
        "{thread}",
        "Threads that are alive",
        () -> ManagementFactory.getThreadMXBean().getThreadCount());
    watchCollections();
    Pools.start();
  }

  private static double residentMemory(MemoryMXBean memory) {
    try {
      Matcher found = RESIDENT.matcher(Files.readString(STATUS));
      if (found.find()) {
        return Long.parseLong(found.group(1)) * 1024.0;
      }
    } catch (IOException | SecurityException notLinux) {
      // What Java took from the system is less than the process holds, and the best that is known
    }
    return memory.getHeapMemoryUsage().getCommitted()
        + memory.getNonHeapMemoryUsage().getCommitted();
  }

  private static void watchCollections() {
    Histogram duration =
        Instruments.histogram("jvm.gc.duration", "s", "How long it takes to free memory");
    ManagementFactory.getGarbageCollectorMXBeans().stream()
        .filter(collector -> collector instanceof GarbageCollectorMXBean)
        .filter(collector -> collector instanceof NotificationEmitter)
        .forEach(collector ->
            ((NotificationEmitter) collector)
                .addNotificationListener(
                    (notification, handback) -> Safely.run(() -> report(notification, duration)),
                    null,
                    null));
  }

  private static void report(Notification notification, Histogram duration) {
    if (!notification
        .getType()
        .equals(GarbageCollectionNotificationInfo.GARBAGE_COLLECTION_NOTIFICATION)) {
      return;
    }
    GarbageCollectionNotificationInfo collection =
        GarbageCollectionNotificationInfo.from((CompositeData) notification.getUserData());
    // A cycle of ZGC or Shenandoah runs next to the app, which stands still only for its pauses
    boolean isConcurrent = collection.getGcAction().contains("cycle");
    if (!isConcurrent) {
      duration.record(
          collection.getGcInfo().getDuration() / 1000.0,
          Map.of("jvm.gc.action", collection.getGcAction()));
    }
  }
}
