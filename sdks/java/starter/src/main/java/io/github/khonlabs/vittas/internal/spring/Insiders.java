package io.github.khonlabs.vittas.internal.spring;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Stream;
import org.springframework.asm.ClassReader;
import org.springframework.asm.ClassVisitor;
import org.springframework.asm.Label;
import org.springframework.asm.MethodVisitor;
import org.springframework.asm.Opcodes;
import org.springframework.asm.SpringAsmInfo;
import org.springframework.asm.Type;
import org.springframework.core.io.Resource;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;
import org.springframework.util.ClassUtils;
import org.springframework.util.ConcurrentReferenceHashMap;

/**
 * Finds code that reaches into an object past its public methods. A nested class can read the
 * private fields around it, a static method those of its argument, and a class those of others in
 * its package. On a proxy such a field is empty, and the app would get a wrong value.
 *
 * <p>No annotation or signature tells, so this reads the code. It says yes when it is not sure.
 */
final class Insiders {

  private static final Map<String, List<Reach>> KNOWN = new ConcurrentReferenceHashMap<>();
  private static final Map<Package, List<Resource>> PACKAGES = new ConcurrentReferenceHashMap<>();

  private Insiders() {}

  /**
   * What one method does with objects that may not be its own.
   *
   * @param types of the objects that it gets from anywhere, by their internal names
   * @param members that it uses on something else than {@code this}, such as {@code
   *     shop/Orders.count:I}
   */
  private record Reach(Set<String> types, Set<String> members) {

    /** How {@code wait()} and {@code notifyAll()} look among the members. */
    static final String SIGNAL = "java/lang/Object.signal";
  }

  /**
   * @param members the fields and methods that a proxy does not have, such as {@code count:I}
   * @param areShared whether other classes of the package see some of them too
   */
  static boolean reachInto(Class<?> type, Set<String> members, boolean areShared) {
    List<Class<?>> parts = Proxies.partsOf(type);
    Set<String> names = new HashSet<>();
    parts.forEach(part -> names.add(Type.getInternalName(part)));
    // Whoever wakes up its threads has to hold the same object, and others only have the proxy
    if (parts.stream()
        .flatMap(Insiders::nestOf)
        .flatMap(List::stream)
        .anyMatch(reach -> reach.members().contains(Reach.SIGNAL))) {
      return true;
    }
    return parts.stream()
        .flatMap(part -> areShared ? Stream.concat(nestOf(part), packageOf(part)) : nestOf(part))
        .flatMap(List::stream)
        .filter(reach -> reach.types().stream().anyMatch(names::contains))
        .flatMap(reach -> reach.members().stream())
        .anyMatch(used -> {
          int end = used.indexOf('.');
          return names.contains(used.substring(0, end))
              && members.contains(used.substring(end + 1));
        });
  }

  /** Classes that are written inside of each other share everything. */
  private static Stream<List<Reach>> nestOf(Class<?> type) {
    return Stream.of(type.getNestMembers())
        .map(member -> KNOWN.computeIfAbsent(member.getName(), unknown -> read(member)));
  }

  private static List<Reach> read(Class<?> type) {
    try (InputStream code = type.getResourceAsStream(ClassUtils.getClassFileName(type))) {
      return read(code);
    } catch (IOException unreadable) {
      throw new UncheckedIOException(unreadable);
    }
  }

  private static Stream<List<Reach>> packageOf(Class<?> type) {
    return PACKAGES.computeIfAbsent(type.getPackage(), unknown -> filesNextTo(type)).stream()
        .map(file -> {
          String name = file.getFilename();
          String known =
              type.getPackageName() + "." + name.substring(0, name.length() - ".class".length());
          return KNOWN.computeIfAbsent(known, unknown -> read(file));
        });
  }

  private static List<Resource> filesNextTo(Class<?> type) {
    try {
      String folder = ClassUtils.classPackageAsResourcePath(type);
      return List.of(
          new PathMatchingResourcePatternResolver(type.getClassLoader())
              .getResources("classpath*:" + folder + "/*.class"));
    } catch (IOException unreadable) {
      throw new UncheckedIOException(unreadable);
    }
  }

  private static List<Reach> read(Resource file) {
    try (InputStream code = file.getInputStream()) {
      return read(code);
    } catch (IOException unreadable) {
      throw new UncheckedIOException(unreadable);
    }
  }

  private static List<Reach> read(InputStream code) throws IOException {
    List<Reach> found = new ArrayList<>();
    new ClassReader(code)
        .accept(
            new ClassVisitor(SpringAsmInfo.ASM_VERSION) {
              @Override
              public MethodVisitor visitMethod(
                  int access, String name, String descriptor, String signature, String[] thrown) {
                Reach reach = new Reach(new HashSet<>(), new HashSet<>());
                return new MethodReader((access & Opcodes.ACC_STATIC) != 0, descriptor, reach) {
                  @Override
                  public void visitEnd() {
                    if (!reach.types().isEmpty() && !reach.members().isEmpty()
                        || reach.members().contains(Reach.SIGNAL)) {
                      found.add(reach);
                    }
                  }
                };
              }
            },
            ClassReader.SKIP_DEBUG | ClassReader.SKIP_FRAMES);
    return found;
  }

  /** Every value has a type in the code of Java, so an object can only come from a few places. */
  private static class MethodReader extends MethodVisitor {

    /** How a class calls the object that it was made inside of, which is a real one. */
    private static final String AROUND = "this$";

    private final boolean isStatic;
    private final Reach reach;

    /** Whether the last instruction gave the object that the method belongs to. */
    private boolean isAtThis;

    MethodReader(boolean isStatic, String descriptor, Reach reach) {
      super(SpringAsmInfo.ASM_VERSION);
      this.isStatic = isStatic;
      this.reach = reach;
      Stream.of(Type.getArgumentTypes(descriptor)).forEach(this::gets);
    }

    private void gets(Type type) {
      Type one = type.getSort() == Type.ARRAY ? type.getElementType() : type;
      if (one.getSort() == Type.OBJECT && !one.getInternalName().startsWith("java/")) {
        reach.types().add(one.getInternalName());
      }
    }

    @Override
    public void visitVarInsn(int code, int index) {
      isAtThis = code == Opcodes.ALOAD && index == 0 && !isStatic;
    }

    @Override
    public void visitInsn(int code) {
      isAtThis &= code == Opcodes.DUP;
    }

    @Override
    public void visitTypeInsn(int code, String type) {
      isAtThis = false;
      if (code == Opcodes.CHECKCAST) {
        gets(Type.getObjectType(type));
      }
    }

    @Override
    public void visitFieldInsn(int code, String owner, String name, String descriptor) {
      boolean isAround = code == Opcodes.GETFIELD && isAtThis && name.startsWith(AROUND);
      if (code == Opcodes.GETFIELD && !isAtThis || code == Opcodes.PUTFIELD) {
        uses(owner, name, descriptor);
      }
      if (code != Opcodes.PUTFIELD && code != Opcodes.PUTSTATIC && !isAround) {
        gets(Type.getType(descriptor));
      }
      isAtThis = isAround;
    }

    @Override
    public void visitMethodInsn(
        int code, String owner, String name, String descriptor, boolean isInterface) {
      isAtThis = false;
      gets(Type.getReturnType(descriptor));
      if (owner.equals("java/lang/Object") && (name.equals("wait") || name.startsWith("notify"))) {
        reach.members().add(Reach.SIGNAL);
      }
      if (code != Opcodes.INVOKESTATIC && !name.equals("<init>")) {
        uses(owner, name, descriptor);
      }
    }

    private void uses(String owner, String name, String descriptor) {
      if (!owner.startsWith("java/") && !owner.startsWith("[")) {
        reach.members().add(owner + "." + name + ":" + descriptor);
      }
    }

    /** The code can come here from elsewhere, with another object. */
    @Override
    public void visitLabel(Label label) {
      isAtThis = false;
    }
  }
}
