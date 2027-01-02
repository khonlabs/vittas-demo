package com.acme.shop;

import org.springframework.boot.CommandLineRunner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.jdbc.core.JdbcTemplate;

@SpringBootApplication
public class Shop {
  public static void main(String[] args) {
    SpringApplication.run(Shop.class, args);
  }

  @Bean
  CommandLineRunner migrate(JdbcTemplate jdbc) {
    return args -> {
      for (String query :
          new String[] {
            "CREATE TABLE IF NOT EXISTS java_users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE)",
            "CREATE TABLE IF NOT EXISTS java_customers (id uuid PRIMARY KEY, email text)",
            "CREATE TABLE IF NOT EXISTS java_profiles (id uuid PRIMARY KEY, name text)",
            "CREATE TABLE IF NOT EXISTS java_invoices (id uuid PRIMARY KEY, total int)",
            "CREATE TABLE IF NOT EXISTS java_deposits (amount numeric(8, 2))"
          }) jdbc.execute(query);
    };
  }
}
