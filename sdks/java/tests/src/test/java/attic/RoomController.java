package attic;

import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.Arrays;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
class RoomController {

  private final Rooms rooms;
  private final JdbcTemplate database;
  private final TransactionTemplate transaction;

  /** Asks for the class of the app, and not only for a {@code DataSource}. */
  RoomController(Rooms rooms, JdbcTemplate database, TransactionTemplate transaction) {
    this.rooms = rooms;
    this.database = database;
    this.transaction = transaction;
    database.execute("create table if not exists guest (name varchar(20))");
  }

  @GetMapping("/guests")
  int guests() {
    return database.queryForObject("select count(*) from guest where name = 'Ada'", Integer.class);
  }

  @GetMapping("/guests/none")
  String none() {
    return transaction.execute(status -> "nobody");
  }

  @GetMapping("/guests/left")
  String left() {
    return transaction.execute(status -> {
      database.update("insert into guest values ('Bob')");
      status.setRollbackOnly();
      return "gone";
    });
  }

  /** Forgets the first one again before it sends anything. */
  @GetMapping("/guests/changed")
  String changed() throws SQLException {
    try (Connection connection = rooms.getConnection();
        Statement changes = connection.createStatement()) {
      changes.addBatch("update guest set name = 'Cleo'");
      changes.clearBatch();
      changes.addBatch("insert into guest values ('Ada')");
      changes.addBatch("delete from guest");
      return Arrays.toString(changes.executeBatch()) + (changes.getConnection() == connection);
    }
  }
}
