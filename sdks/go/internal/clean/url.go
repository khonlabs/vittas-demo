package clean

import (
	"net/url"
	"strings"
)

// Address is what is left of a URL without its query, its user and the ids in its path.
type Address struct {
	// URL is such as `https://api.bank.com/charges/:id`
	URL string
	// Target is the same without the scheme
	Target string
}

// URL keeps only the shape of the path, because addresses of external services often contain keys.
func URL(address *url.URL) Address {
	target := address.Host + Path(address.EscapedPath())
	return Address{URL: address.Scheme + "://" + target, Target: target}
}

// Path keeps only the shape of a path, such as `/orders/:id`.
func Path(path string) string {
	segments := strings.Split(path, "/")
	for index, segment := range segments {
		if isVariable(segment) {
			segments[index] = ":id"
		}
	}
	return strings.Join(segments, "/")
}

// Parts of a path that are ids, keys or addresses of people, such as `/bot<token>/sendMessage`
func isVariable(segment string) bool {
	if strings.Contains(segment, "@") {
		return true
	}
	digits := 0
	for _, letter := range segment {
		if letter >= '0' && letter <= '9' {
			digits++
		}
	}
	return digits > 0 && (digits == len(segment) || len(segment) >= 8) || len(segment) >= 32
}
