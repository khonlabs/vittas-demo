package shop;

import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

@RestControllerAdvice
class ShopErrors {

  @ExceptionHandler
  ProblemDetail handle(OutOfStock thrown) {
    return ProblemDetail.forStatusAndDetail(HttpStatus.CONFLICT, thrown.getMessage());
  }
}
