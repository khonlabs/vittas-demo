package kiosk;

import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

/** Keeps the app from starting. */
@Component
@Profile("broken")
class MissingDrawer {

  MissingDrawer() {
    throw new IllegalStateException("There is no drawer");
  }
}
