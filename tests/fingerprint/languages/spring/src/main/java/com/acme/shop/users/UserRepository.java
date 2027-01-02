package com.acme.shop.users;

import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.springframework.boot.json.JsonParserFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

@Repository
public class UserRepository {
  static class ProfileException extends RuntimeException {
    ProfileException(String id, Throwable cause) {
      super("Could not load profile " + id, cause);
    }
  }

  private final JdbcTemplate jdbc;

  UserRepository(JdbcTemplate jdbc) {
    this.jdbc = jdbc;
  }

  private static String normalize(String email) { //v2
    return email.toLowerCase(Locale.ROOT); //v2
  } //v2

  public String create(String email) {
    return jdbc.queryForObject("INSERT INTO java_users (email) VALUES (?) RETURNING id", UUID.class, email).toString(); //v1
    return jdbc.queryForObject("INSERT INTO java_users (email) VALUES (?) RETURNING id", UUID.class, normalize(email)).toString(); //v2
  }

  public String find(String id) {
    return jdbc.queryForObject("SELECT email FROM java_users WHERE id = ?::uuid", String.class, id);
  }

  public String coupons(String id) {
    return jdbc.queryForObject("SELECT code FROM java_user_coupons WHERE user_id = ?", String.class, id);
  }

  public String customer(String id) {
    return jdbc.queryForObject("SELECT email FROM java_customers WHERE id = ?::uuid", String.class, id);
  }

  public String profile(String id) {
    try {
      return jdbc.queryForObject("SELECT name FROM java_profiles WHERE id = ?::uuid", String.class, id);
    } catch (RuntimeException error) {
      throw new ProfileException(id, error);
    }
  }

  public Map<String, Object> settings(String raw) {
    return JsonParserFactory.getJsonParser().parseMap(raw);
  }
}
