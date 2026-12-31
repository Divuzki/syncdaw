// Where cloud studios run: their network, their machine images, and who may manage them.
param name string
param location string
param tags object
param principalId string

resource nsg 'Microsoft.Network/networkSecurityGroups@2024-01-01' = {
  name: 'nsg-${name}-studios'
  location: location
  tags: tags
  properties: {
    securityRules: [
      // Studios call out; nothing calls in. Replies to calls a studio made are always let through.
      { name: 'no-inbound', properties: { priority: 100, direction: 'Inbound', access: 'Deny', protocol: '*', sourceAddressPrefix: '*', sourcePortRange: '*', destinationAddressPrefix: '*', destinationPortRange: '*' } }
      { name: 'no-other-studios', properties: { priority: 100, direction: 'Outbound', access: 'Deny', protocol: '*', sourceAddressPrefix: '*', sourcePortRange: '*', destinationAddressPrefix: '10.30.0.0/16', destinationPortRange: '*' } }
      // A studio belongs to an artist, not to us, so it can't be used to send mail or scan for servers.
      { name: 'no-mail-or-remote-login', properties: { priority: 110, direction: 'Outbound', access: 'Deny', protocol: 'Tcp', sourceAddressPrefix: '*', sourcePortRange: '*', destinationAddressPrefix: '*', destinationPortRanges: [ '22', '23', '25', '135-139', '445', '465', '587', '3389' ] } }
    ]
  }
}
resource vnet 'Microsoft.Network/virtualNetworks@2024-01-01' = {
  name: 'vnet-${name}-studios'
  location: location
  tags: tags
  properties: {
    addressSpace: { addressPrefixes: [ '10.30.0.0/16' ] }
    subnets: [ { name: 'studios', properties: { addressPrefix: '10.30.0.0/20', networkSecurityGroup: { id: nsg.id } } } ]
  }
}
resource gallery 'Microsoft.Compute/galleries@2023-07-03' = {
  name: 'gal_${replace(name, '-', '_')}'
  location: location
  tags: tags
}

// Enough to create, start, stop and delete studio machines in this group, and to read its images.
var vmContributor = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '9980e02c-c2be-4d73-94e8-173b1dc7cf3c')
var networkContributor = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '4d97b98b-1d4f-4787-a291-c67834d212e7')
var reader = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'acdd72a7-3385-48ef-bd42-f606fba81ae7')
resource roles 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for role in [ vmContributor, networkContributor, reader ]: {
  name: guid(resourceGroup().id, principalId, role)
  properties: { principalId: principalId, principalType: 'ServicePrincipal', roleDefinitionId: role }
}]

output subnetId string = vnet.properties.subnets[0].id
output galleryName string = gallery.name
