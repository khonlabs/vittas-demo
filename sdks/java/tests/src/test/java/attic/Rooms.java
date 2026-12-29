package attic;

import java.util.Map;
import javax.sql.DataSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.lookup.AbstractRoutingDataSource;
import org.springframework.stereotype.Component;

/** Picks a database for each request. It needs a service that needs the database. */
@Component
class Rooms extends AbstractRoutingDataSource {

  @Autowired private Guests guests;

  Rooms() {
    DataSource north = new DriverManagerDataSource("jdbc:h2:mem:attic;DB_CLOSE_DELAY=-1", "sa", "");
    setTargetDataSources(Map.of("north", north));
    setDefaultTargetDataSource(north);
  }

  @Override
  protected Object determineCurrentLookupKey() {
    return guests.room();
  }

  @Component
  static class Guests {

    @Autowired private DataSource database;

    String room() {
      return database == null ? "nowhere" : "north";
    }
  }
}
