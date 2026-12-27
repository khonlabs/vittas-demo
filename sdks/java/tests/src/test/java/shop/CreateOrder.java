package shop;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import java.util.List;

public record CreateOrder(
    @Positive int amount, @NotNull @Email String email, @Valid List<Item> items) {

  public record Item(@Positive int count) {}
}
