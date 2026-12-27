package chat;

import graphql.GraphQLError;
import java.util.List;
import java.util.NoSuchElementException;
import org.springframework.graphql.data.method.annotation.Argument;
import org.springframework.graphql.data.method.annotation.GraphQlExceptionHandler;
import org.springframework.graphql.data.method.annotation.MutationMapping;
import org.springframework.graphql.data.method.annotation.QueryMapping;
import org.springframework.graphql.data.method.annotation.SchemaMapping;
import org.springframework.graphql.execution.ErrorType;
import org.springframework.stereotype.Controller;

@Controller
class RoomApi {

  record Room(String id, String name) {}

  private final Visits visits;

  RoomApi(Visits visits) {
    this.visits = visits;
  }

  @QueryMapping
  List<Room> rooms() {
    return List.of(new Room("1", "Lobby"), new Room("2", "Attic"));
  }

  @QueryMapping
  Room room(@Argument String id) {
    if (!id.equals("1")) {
      throw new NoSuchElementException("There is no room " + id);
    }
    return new Room(id, "Lobby");
  }

  @QueryMapping
  Room broken() {
    throw new IllegalStateException("The door is stuck");
  }

  @MutationMapping
  Room open(@Argument String name) {
    return new Room("3", name);
  }

  @SchemaMapping
  List<String> guests(Room room) throws InterruptedException {
    Thread.sleep(2);
    return List.of("Ann");
  }

  @GraphQlExceptionHandler
  GraphQLError explain(NoSuchElementException thrown) {
    return GraphQLError.newError()
        .errorType(ErrorType.NOT_FOUND)
        .message(thrown.getMessage())
        .build();
  }
}
