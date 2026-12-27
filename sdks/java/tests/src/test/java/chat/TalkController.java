package chat;

import org.springframework.messaging.handler.annotation.DestinationVariable;
import org.springframework.messaging.handler.annotation.MessageMapping;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ResponseBody;

@Controller
@MessageMapping("/rooms")
class TalkController {

  private final Visits visits;

  TalkController(Visits visits) {
    this.visits = visits;
  }

  @MessageMapping("/{room}/say")
  String say(@DestinationVariable String room, String text) {
    if (text.equals("boom")) {
      throw new IllegalStateException("Nobody says that");
    }
    visits.add(room);
    return text;
  }

  /** The same class can have methods for requests. */
  @GetMapping("/rules")
  @ResponseBody
  String rules() {
    return "Be kind";
  }
}
