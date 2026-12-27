package courier;

import java.util.List;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

@RestController
class ParcelController {

  private final Post post;

  ParcelController(Post post) {
    this.post = post;
  }

  @PostMapping("/parcels")
  void send(@RequestBody String parcel) throws Exception {
    post.send("parcels", parcel);
  }

  @PostMapping("/letters")
  void sendAll(@RequestBody List<String> letters) throws Exception {
    for (String letter : letters) {
      post.send("letters", letter);
    }
  }

  @PostMapping("/lost/{kind}")
  void sendNowhere(@PathVariable String kind, @RequestBody String parcel) throws Exception {
    post.send(kind, parcel);
  }
}
