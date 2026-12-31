// Everything SyncDAW needs in Azure. scripts/deploy.sh runs this for you.
targetScope = 'subscription'

@description('Short name used in every resource, such as "syncdaw".')
@minLength(3)
@maxLength(12)
param name string = 'syncdaw'
param location string
@description('The SyncDAW server image. A placeholder is used until the first build finishes.')
param image string = ''
@secure()
param dbPassword string
@secure()
param appSecret string
@secure()
param turnSecret string
@secure()
param relayPassword string
@description('Your own domain, such as app.example.com. Leave empty to use the address Azure gives you.')
param customDomain string = ''
@description('Set by deploy.sh once the domain has a certificate.')
param certificateId string = ''
param adminEmails string = ''
param supportEmail string = ''
param termsUrl string = ''
param privacyUrl string = ''
param downloadUrl string = ''
@description('Verified sender from your own email domain. Leave empty to use the one Azure provides.')
param emailFrom string = ''
param googleClientId string = ''
@secure()
param googleClientSecret string = ''
@secure()
param stripeSecretKey string = ''
@secure()
param stripeWebhookSecret string = ''
@description('Turns on cloud studios.')
param studios bool = true
@description('The most studios that can run at once, across everyone. This caps what studios can cost.')
param studioMaxRunning int = 10
param studioHibernate bool = false
param includedLicenseDaws string = ''
param studioSizeLinux string = 'Standard_D4as_v5'
param studioSizeWindows string = 'Standard_D4as_v5'
@description('Copies of the server. Two or more keeps the site up during updates and failures.')
param minReplicas int = 1
param maxReplicas int = 4
@description('Azure tells this address when something needs attention.')
param alertEmail string = ''
@description('Runs a standby database in another zone. Costs about twice as much; needs a General Purpose size.')
param dbHighAvailability bool = false
param dbSku string = 'Standard_B1ms'

var tags = { app: 'syncdaw' }

resource rg 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: 'rg-${name}'
  location: location
  tags: tags
}
// Studios live apart from everything else, so the server's right to manage machines reaches nothing but studios.
resource studioRg 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: 'rg-${name}-studios'
  location: location
  tags: tags
}

module core 'core.bicep' = {
  scope: rg
  name: 'core'
  params: {
    name: name
    location: location
    tags: tags
    dbPassword: dbPassword
    dbSku: dbSku
    dbHighAvailability: dbHighAvailability
    turnSecret: turnSecret
    relayPassword: relayPassword
    alertEmail: alertEmail
  }
}

module studioResources 'studios.bicep' = {
  scope: studioRg
  name: 'studios'
  params: {
    name: name
    location: location
    tags: tags
    principalId: core.outputs.identityPrincipalId
  }
}

module app 'app.bicep' = {
  scope: rg
  name: 'app'
  params: {
    name: name
    location: location
    tags: tags
    image: image
    core: core.outputs.forApp
    dbPassword: dbPassword
    appSecret: appSecret
    turnSecret: turnSecret
    customDomain: customDomain
    certificateId: certificateId
    minReplicas: minReplicas
    maxReplicas: maxReplicas
    emailFrom: emailFrom
    googleClientId: googleClientId
    googleClientSecret: googleClientSecret
    stripeSecretKey: stripeSecretKey
    stripeWebhookSecret: stripeWebhookSecret
    alertEmail: alertEmail
    settings: {
      ADMIN_EMAILS: adminEmails
      SUPPORT_EMAIL: supportEmail
      TERMS_URL: termsUrl
      PRIVACY_URL: privacyUrl
      DOWNLOAD_URL: downloadUrl
      STUDIO_PROVIDER: studios ? 'azure' : 'none'
      STUDIO_MAX_RUNNING: string(studioMaxRunning)
      STUDIO_HIBERNATE: string(studioHibernate)
      STUDIO_RESOURCE_GROUP: studioRg.name
      STUDIO_SUBNET_ID: studioResources.outputs.subnetId
      STUDIO_GALLERY: studioResources.outputs.galleryName
      STUDIO_VM_SIZE_LINUX: studioSizeLinux
      STUDIO_VM_SIZE_WINDOWS: studioSizeWindows
      INCLUDED_LICENSE_DAWS: includedLicenseDaws
      AZURE_SUBSCRIPTION_ID: subscription().subscriptionId
      AZURE_LOCATION: location
    }
  }
}

output resourceGroup string = rg.name
output studioResourceGroup string = studioRg.name
output registry string = core.outputs.forApp.registryName
output appName string = app.outputs.appName
output environmentName string = core.outputs.forApp.environmentName
output url string = app.outputs.url
output defaultHostname string = app.outputs.defaultHostname
output domainVerificationId string = app.outputs.domainVerificationId
output gallery string = studioResources.outputs.galleryName
output buildSubnetId string = studioResources.outputs.subnetId
