package courier;

/** What carries the parcels. */
interface Post {
  void send(String kind, String content) throws Exception;
}
