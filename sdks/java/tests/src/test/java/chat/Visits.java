package chat;

import java.time.Duration;
import java.util.List;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

@Service
class Visits {

  private final StringRedisTemplate redis;

  Visits(StringRedisTemplate redis) {
    this.redis = redis;
  }

  Long add(String room) {
    return redis.opsForValue().increment("vittas-test:visits:" + room);
  }

  /** Waits for the answer to each one before it sends the next. */
  List<Long> addEach(List<String> rooms) {
    return rooms.stream().map(this::add).toList();
  }

  /** Sends all of them at once. */
  List<Object> addAll(List<String> rooms) {
    return redis.executePipelined(
        (org.springframework.data.redis.core.RedisCallback<Object>)
            connection -> {
              for (String room : rooms) {
                connection.stringCommands().incr(("vittas-test:visits:" + room).getBytes());
              }
              return null;
            });
  }

  /** Redis refuses it, because the value is a number. */
  Long confuse(String room) {
    add(room);
    return redis.opsForList().leftPush("vittas-test:visits:" + room, "Ann");
  }

  /** Waits for longer than the app lets its client wait. */
  String next() {
    return redis.opsForList().leftPop("vittas-test:nobody", Duration.ofSeconds(5));
  }
}
