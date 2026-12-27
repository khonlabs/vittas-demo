package shop;

import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

@Repository
class Reports {

  private final JdbcTemplate database;

  Reports(JdbcTemplate database) {
    this.database = database;
  }

  int total() {
    return database.queryForObject(
        "select coalesce(sum(amount), 0) from purchase where email <> 'secret@example.com'",
        Integer.class);
  }

  int importMany() {
    return database.batchUpdate(
            "insert into import_line (email, amount) values (?, ?)",
            List.of(new Object[] {"a", 1}, new Object[] {"b", 2}, new Object[] {"c", 3}))
        .length;
  }

  int broken() {
    return database.queryForObject("select nothing from purchase", Integer.class);
  }
}
