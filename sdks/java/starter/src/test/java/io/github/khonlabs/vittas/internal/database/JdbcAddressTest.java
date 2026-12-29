package io.github.khonlabs.vittas.internal.database;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.khonlabs.vittas.internal.core.Database;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

/** Which database an address leads to. */
class JdbcAddressTest {

  @ParameterizedTest
  @CsvSource(
      delimiter = '|',
      value = {
        "jdbc:postgresql://db.internal:5433/shop?user=me&password=x | postgresql | shop | db.internal | 5433",
        "jdbc:postgresql://db/shop | postgresql | shop | db | 0",
        "jdbc:postgresql:shop | postgresql | shop | '' | 0",
        "jdbc:postgresql://a:1,b:2/shop | postgresql | shop | a | 1",
        "jdbc:postgresql://[::1]:5432/shop | postgresql | shop | [::1] | 5432",
        "jdbc:mysql://me:secret@db:3306/shop?useSSL=true | mysql | shop | db | 3306",
        "jdbc:mysql:replication://a:3306,b:3307/shop | mysql | shop | a | 3306",
        "jdbc:mariadb://db/shop | mariadb | shop | db | 0",
        "jdbc:aws-wrapper:postgresql://cluster.aws:5432/shop | postgresql | shop | cluster.aws | 5432",
        "jdbc:oracle:thin:@db:1521:XE | oracle.db | XE | db | 1521",
        "jdbc:oracle:thin:@//db:1521/orders.internal | oracle.db | orders.internal | db | 1521",
        "jdbc:oracle:thin:me/secret@//db:1521/orders | oracle.db | orders | db | 1521",
        "jdbc:oracle:thin:@shop_high | oracle.db | '' | shop_high | 0",
        "jdbc:oracle:thin:@(DESCRIPTION=(ADDRESS=(HOST=db))(CONNECT_DATA=(SERVICE_NAME=shop))) | oracle.db | shop | '' | 0",
        "jdbc:sqlserver://db\\EXPRESS:1433 | microsoft.sql_server | '' | db | 1433",
        "jdbc:sqlserver://db:1433;databaseName=shop;user=me | microsoft.sql_server | shop | db | 1433",
        "jdbc:sqlserver://db\\EXPRESS;encrypt=true;database=shop | microsoft.sql_server | shop | db | 0",
        "jdbc:h2:mem:shop;DB_CLOSE_DELAY=-1 | h2database | shop | '' | 0",
        "jdbc:h2:tcp://db:9092/~/shop | h2database | shop | db | 9092",
        "jdbc:h2:file:./data/shop | h2database | shop | '' | 0",
        "jdbc:sqlite:data/shop.db | sqlite | shop.db | '' | 0",
        "jdbc:hsqldb:mem:shop | hsqldb | shop | '' | 0",
        "jdbc:tc:postgresql:17:///shop | postgresql | shop | '' | 0",
        "jdbc:clickhouse:http://db:8123/events | clickhouse | events | db | 8123",
        "jdbc:unknown://db:1/shop | other_sql | shop | db | 1",
      })
  void readsTheAddressesOfEachDriver(
      String address, String system, String name, String host, int port) {
    assertThat(JdbcAddress.read(address)).isEqualTo(new Database("JDBC", system, name, host, port));
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "jdbc:sqlserver://db:1433;user=sa;password=Abc:Secret99",
        "jdbc:sqlserver://db;password={a;b:Secret99}",
        "jdbc:mysql://db:3306/?user=app&password=pa/Secret99",
        "jdbc:mysql://app:p/Secret99@db:3306/shop",
        "jdbc:postgresql://db/?user=a&password=x/Secret99",
        "jdbc:clickhouse://db:8123?password=a/Secret99",
        "jdbc:oracle:thin:scott/p@a@Secret99@host:1521/orcl",
      })
  void neverTakesAPasswordForAName(String address) {
    assertThat(JdbcAddress.read(address).toString()).doesNotContain("Secret99");
  }
}
