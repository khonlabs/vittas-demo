package shop;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.Id;

@Entity
public class Purchase {

  @Id @GeneratedValue private Long id;

  @Column(unique = true)
  private String email;

  private int amount;

  protected Purchase() {}

  Purchase(String email, int amount) {
    this.email = email;
    this.amount = amount;
  }

  public Long getId() {
    return id;
  }

  public String getEmail() {
    return email;
  }

  public int getAmount() {
    return amount;
  }
}
