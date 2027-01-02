package com.acme.shop.billing;

import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

@Service
public class BillingService {
  static class InsufficientFundsException extends RuntimeException {
    InsufficientFundsException(int balance, int amount) {
      super("Balance " + balance + " is less than " + amount);
    }
  }

  private final JdbcTemplate jdbc;

  BillingService(JdbcTemplate jdbc) {
    this.jdbc = jdbc;
  }

  public void refund() {} //v2

  private void debit(int balance, int amount) {
    if (amount > balance) throw new InsufficientFundsException(balance, amount);
  }

  public void transfer(int balance, int amount) {
    debit(balance, amount);
  }

  public void schedule(int balance, int amount) {
    debit(balance, amount);
  }

  public void limit(String phone) {
    throw new IllegalStateException("Daily limit reached for " + phone);
  }

  public int invoice(String id) {
    return jdbc.queryForObject("SELECT total FROM java_invoices WHERE id = ?::uuid", Integer.class, id);
  }

  public int average(List<Integer> amounts) {
    int sum = 0;
    for (int amount : amounts) sum += amount;
    return sum / amounts.size();
  }

  public void deposit(long amount) {
    jdbc.update("INSERT INTO java_deposits (amount) VALUES (?)", amount);
  }

  public void notify(String id) {
    int attempts = 3;
    throw new IllegalStateException("Gave up after " + attempts + " attempts: mailbox of user " + id + " is full");
  }

  public double receipt(Map<String, Object> values) {
    return (Double) values.get("rate") * 1.07;
  }
}
