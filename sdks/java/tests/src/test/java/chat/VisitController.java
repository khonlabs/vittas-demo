package chat;

import java.util.List;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

@RestController
class VisitController {

  private final Visits visits;

  VisitController(Visits visits) {
    this.visits = visits;
  }

  @PostMapping("/rooms/{room}/visits")
  Long add(@PathVariable String room) {
    return visits.add(room);
  }

  @PostMapping("/visits")
  int addAll(@RequestBody List<String> rooms) {
    return visits.addAll(rooms).size();
  }

  @PostMapping("/visits/one-by-one")
  int addEach(@RequestBody List<String> rooms) {
    return visits.addEach(rooms).size();
  }

  @PostMapping("/rooms/{room}/confusion")
  Long confuse(@PathVariable String room) {
    return visits.confuse(room);
  }

  @GetMapping("/visits/next")
  String next() {
    return visits.next();
  }
}
