# Single sign-on

People can sign in to Trip with your identity provider instead of a Trip password. Any provider that speaks OpenID Connect should work, such as Authentik, Authelia, Keycloak, Pocket ID or Google. It is tested on every change against Dex; the others are untested.

Garage can use the same provider. Set it up in both, and someone signed in to one opens the other without typing a password.

## Setting it up

1. In your provider, add an application (sometimes called a client) for Trip. Choose a confidential web application, with the scopes `openid`, `email` and `profile`.
2. Register the redirect address shown in **Admin → Sign-in**. It is Trip's own address followed by `/api/auth/sso/callback`, such as `https://trip.example.com/api/auth/sso/callback`. If people open Trip at more than one address, register each.
3. Copy the issuer address, client ID and client secret into **Admin → Sign-in**, or set the `OAUTH_` [environment variables](Environment-variables).
4. Press **Test**, then sign out and use the new button.

For Garage, add a second application in the same provider and fill in **Garage → Settings → Admin → Sign-in**.

## Who gets in

Only people an admin has added under **Admin → People & roles**. Trip matches them by email, so the email in Trip must be the one the provider has. Signing in never creates an account.

The provider must say the email is verified. If yours says nothing about it, you can choose to trust it anyway. Only do that when people can't type any email address they like into the provider, because the email decides whose account opens. An email the provider says is *not* verified is always refused.

## Links between Trip and Garage

- **Garage to Trip:** a journal link opened while signed out goes straight to the provider and back to that page.
- **Trip to Garage:** a link opened while signed out of Garage shows Garage's sign-in screen, where one press of the provider's button signs you in.

## If it stops working

Passwords keep working, so an admin can always sign in with one. The first admin account is always made with a password. To turn single sign-on off, remove the client secret in **Admin → Sign-in**, or empty `OAUTH_CLIENT_SECRET`.

**Admin → Sign-in** shows the last sign-in and the last problem since Trip started. The sign-in screen says why someone was refused:

| Message | What to do |
|---|---|
| Nobody in Trip has that email address | Add the person, or correct their email, under **People & roles**. |
| The provider doesn't say your email address is verified | Verify it in the provider, or see *Who gets in*. |
| The provider didn't share your email address | Allow the `email` scope for Trip in the provider. |
| The provider can't be used right now | Read the last problem in **Admin → Sign-in**. A wrong client secret shows there. |
| That sign-in took too long, or began in another browser | Try again. A sign-in must be finished within 10 minutes. |

Signing out of Trip does not sign you out of the provider.
