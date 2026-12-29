# Video clicks and native playback

`gallery.videoClickMode` keeps its existing values and default. The setting is
part of persisted XEG gallery settings. Use **Settings → Video clicks** to select
the mode; saved enum values and migration behavior stay the same.

| Value                           | Video click behavior                                                                                                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `block-controls-only` (default) | **Open gallery from the video area.** Eligible video surfaces open the gallery; ordinary player controls stay in X.                                                                              |
| `block-all`                     | **Keep video clicks in X.** Video interactions stay in X, including videos without a marked player wrapper.                                                                                      |
| `allow-all`                     | **Also open from supported play buttons.** Eligible surfaces and validated unmarked play buttons may open the gallery. Ordinary player controls, sliders, links and unrelated actions stay in X. |

X Web can place a transparent button over the video even when the player
has no `videoPlayer` marker. Its label can say “Pause” while playing. The
default mode treats the [recognized surface](../src/constants/selectors.ts)
as the video area after validating nearby media. A visible playback or
full-screen control remains a separate target. Test both playing and paused
states when diagnosing a missed click.

An animated GIF can use a standalone video without the group wrapper. XEG
recognizes the transparent button directly inside the trigger immediately
following the GIF MP4. During initial loading, a single image inside the
trigger may duplicate the video poster. Its URL must match the poster and the
poster must identify the same GIF as the adjacent MP4. Removing that duplicate
does not invalidate a pending click. The visible playback button stays in X in all modes,
even when both buttons have the same translated label.

During startup and normal operation, XEG leaves the click in X when it cannot
identify a post to query. A bounded quote can still use the enclosing post for
the request. The response must establish which attachment belongs to the quote.

On a single-video post, X can show the original author's avatar in the
player and link to the original post via a separate `/video/1` credit. The
avatar is not an attachment. When the post and credit disagree, the gallery
can query the credit as a candidate. Only a unique direct match to the
clicked asset can establish ownership. A quoted variant or the host player's
blob URL cannot substitute for that match.

X can also show only a plain status link around the avatar when the pointer
enters the player. For a single video with one such link inside the clicked
trigger and one enclosing post permalink outside the player, XEG queries the
enclosing post. The response must contain one direct match to the clicked
asset. Other competing status links prevent this selection.

A same-document history replacement that keeps the URL unchanged can occur
while X initializes the post. It preserves the pending click and gallery.
A URL change, a new history entry or traversal still retires the old intent.

A button's padding, text and SVG icon use the same control boundaries. An image
or link does not become a video interaction because another video shares its post.
Classification does not establish media ownership: extraction still requires the
exact selected media and a supported source under the [media source policy](media-sources.md).

When comparing a rendered poster with the API thumbnail, check the entire
asset path. For `amplify_video_thumb` and `ext_tw_video_thumb` paths of the
form `/<family>/<numeric ID>/img/<asset>?format=webp`, an extensionless
poster can match the same path ending in `.jpg` or `.webp`. The same rule applies
to `/tweet_video_thumb/<asset>?format=webp` for animated GIFs. If two eligible
attachments match, the poster cannot identify one uniquely. This comparison
does not change the URL used for playback or saving.

Opening the gallery creates a **separate paused player at the beginning**. It
uses the gallery's saved volume and mute settings. Closing the gallery does not
automatically resume playback in X. The gallery does not carry over X's current
position, playing state or audio settings. Existing
[same-gallery source recovery](media-video-loading.md) retains the gallery
player's current intent instead.

Extraction can take time or fail even when X's video is playing. While extraction
is pending, XEG does not pause the host. A failure reports its specific cause and
offers native-player recovery. Choose **Keep video clicks in X** in the failure
notice or press **Alt+Shift+V** to save `block-all`, then use X's video controls.
These actions require loaded settings and trusted input. The shortcut ignores
editable fields. Both actions expire on a new media click, close, navigation or
cleanup. Change **Video clicks** in gallery settings to restore another mode.
XEG does not replay the intercepted click or replace an unconfirmed
video with a poster, a different attachment, or an unknown streaming source.

While the modal is mounted, XEG pauses host videos on opening, later playback,
and insertion of already-playing videos. Gallery-owned videos remain usable.
Closing, cleanup, or modeless renderer recovery removes suppression without
restarting host videos. X may independently replay its own player after close.
