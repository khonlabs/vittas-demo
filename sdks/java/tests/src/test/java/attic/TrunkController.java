package attic;

import attic.Trunks.Bell;
import attic.Trunks.Box;
import attic.Trunks.Clock;
import attic.Trunks.Holds;
import attic.Trunks.Lamp;
import attic.Trunks.Wardrobe;
import attic.shelf.Shelf;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
class TrunkController {

  private final Clock clock;
  private final Bell bell;
  private final Lamp lamp;
  private final Box box;
  private final Wardrobe wardrobe;

  TrunkController(Clock clock, Bell bell, Lamp lamp, Box box, Wardrobe wardrobe) {
    this.clock = clock;
    this.bell = bell;
    this.lamp = lamp;
    this.box = box;
    this.wardrobe = wardrobe;
  }

  /** Makes Spring call this controller for more than requests. */
  @Scheduled(fixedRate = 60_000)
  public void dust() {}

  @GetMapping("/clock")
  private boolean clock() throws InterruptedException {
    return clock.hasTicked();
  }

  @GetMapping("/bell")
  String bell() {
    return bell.ring();
  }

  @GetMapping("/lamp")
  String lamp() {
    return lamp.light + lamp.isItself();
  }

  @GetMapping("/box")
  String box() {
    return Shelf.read(box) + ": " + Trunks.open(box);
  }

  @GetMapping("/wardrobe")
  String wardrobe() {
    Class<?> type = wardrobe.getClass();
    return type.getSimpleName()
        + type.getAnnotation(Holds.class).value()
        + wardrobe.equals(new Wardrobe())
        + new Wardrobe().equals(wardrobe);
  }
}
