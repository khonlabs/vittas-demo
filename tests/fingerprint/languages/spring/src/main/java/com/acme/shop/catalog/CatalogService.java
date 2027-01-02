package com.acme.shop.catalog;

import com.acme.shop.client.UpstreamClient;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Map;
import org.springframework.stereotype.Service;

@Service
public class CatalogService {
  public static class Category {
    public String name;
    public Category parent;
  }

  record Room(int price) {}

  record Guest(int level) {}

  private static final Map<String, Integer> RATES = Map.of("standard", 900);
  private static final Map<String, Room> ROOMS = Map.of("room_1", new Room(900));
  private static final Map<String, Guest> GUESTS = Map.of("gst_1", new Guest(1));
  private final UpstreamClient client;

  CatalogService(UpstreamClient client) {
    this.client = client;
  }

  public String warehouse() { //v2
    return "Bangkok"; //v2
  } //v2

  public Map<?, ?> stock(String status) {
    return client.getJson(System.getenv("UPSTREAM_URL") + "/" + status);
  }

  public Map<?, ?> recommend() {
    return client.getJson(System.getenv("CLOSED_URL") + "/recommendations");
  }

  public Map<?, ?> partner() {
    return client.getJson(System.getenv("SLOW_URL"));
  }

  public byte[] image(String name) throws IOException {
    return Files.readAllBytes(Path.of("images", name));
  }

  public int page(String page) {
    return Integer.parseInt(page);
  }

  public String breadcrumb(Category category) {
    return category.parent == null ? category.name : breadcrumb(category.parent) + " > " + category.name;
  }

  public int rate(String room) {
    return RATES.get(room);
  }

  public int compare(String room) {
    return rate(room) - 100;
  }

  public int move(String roomId, String guestId) {
    Room room = ROOMS.get(roomId == null ? "" : "room_1");
    Guest guest = GUESTS.get(guestId == null ? "" : "gst_1");
    int discount = 5 * guest.level();
    return room.price() - discount;
  }

  public void exportCsv() {
    throw new UnsupportedOperationException("Not implemented yet");
  }

  public void exportPdf() {
    throw new UnsupportedOperationException("Not implemented yet");
  }

  public String time(String zone) {
    return ZoneId.of(zone).getId();
  }

  public String expiry(String text) {
    return LocalDate.parse(text).toString();
  }
}
