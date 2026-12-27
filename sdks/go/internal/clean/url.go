package clean

import (
	"net/url"
	"regexp"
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
	target := address.Host + path(address.EscapedPath())
	return Address{URL: address.Scheme + "://" + target, Target: target}
}

func path(path string) string {
	segments := strings.Split(path, "/")
	for index, segment := range segments {
		if isVariable(segment) {
			segments[index] = ":id"
		}
	}
	return strings.Join(segments, "/")
}

// Parts of a path that are ids or keys, such as `/bot<token>/sendMessage`
func isVariable(segment string) bool {
	digits := 0
	for _, letter := range segment {
		if letter >= '0' && letter <= '9' {
			digits++
		}
	}
	return digits > 0 && (digits == len(segment) || len(segment) >= 8) || len(segment) >= 32
}

var urlInText = regexp.MustCompile(`\bhttps?://[^\s"'<>]+`)

// Message hides secrets in the text of an error, and cleans the addresses in it. The errors of `net/http` contain the whole URL.
func Message(text string) string {
	return Secrets(urlInText.ReplaceAllStringFunc(text, func(found string) string {
		trimmed := strings.TrimRight(found, ".,:;)")
		address, err := url.Parse(trimmed)
		if err != nil {
			return Hidden
		}
		return URL(address).URL + found[len(trimmed):]
	}))
}
